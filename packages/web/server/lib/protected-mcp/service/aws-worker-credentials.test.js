import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { emitServiceFixture } from '../test-support/emitted-service.js';
import { parseDefinition } from './definitions.js';

const ACCESS_TOKEN = 'worker-private-access-token';
const EXPIRES_AT = 4_102_444_800_000;
const awsSso = {
  startUrl: 'https://example.awsapps.com/start', region: 'us-east-1', defaultProfile: 'read',
  profiles: [
    { name: 'read', accountId: '123456789012', roleName: 'ReadOnly' },
    { name: 'ops', accountId: '123456789012', roleName: 'Operations' },
    { name: 'default', accountId: '123456789012', roleName: 'Default' },
  ],
};
const credentials = { secrets: {}, awsSso: { tokens: { accessToken: ACCESS_TOKEN, expiresAt: EXPIRES_AT } } };
const consumeConfig = `
import configparser,json,os,shlex,subprocess
config=configparser.ConfigParser()
config.read(os.environ["AWS_CONFIG_FILE"])
profile=os.environ["AWS_PROFILE"]
section="default" if profile=="default" else "profile "+profile
result=subprocess.run(shlex.split(config[section]["credential_process"]),capture_output=True,text=True,check=True)
print(json.dumps({"account":json.loads(result.stdout)["AccessKeyId"]}))
`;
const workerCode = `
const fs = require('node:fs');
const { execFile } = require('node:child_process');
process.stdin.setEncoding('utf8');
process.stdin.on('data', (text) => {
  const command = JSON.parse(text);
  if (command === 'exit') { process.exit(0); }
  if (command === 'credentials') {
    execFile('python3', ['-c', ${JSON.stringify(consumeConfig)}], (error, stdout) => {
      process.stdout.write(JSON.stringify(error ? { error: error.code } : JSON.parse(stdout)) + '\\n');
    });
    return;
  }
  process.stdout.write(JSON.stringify({
    env: process.env, argv: process.argv,
    config: fs.readFileSync(process.env.AWS_CONFIG_FILE, 'utf8')
  }) + '\\n');
});
`;
let directory;
let connectionDirectory;
let startStdioUpstream;
let server;
let endpoint;
const workers = [];

beforeAll(async () => {
  directory = await fs.mkdtemp('/tmp/opencode/aws-worker-');
  const emitted = path.join(directory, 'emitted');
  await emitServiceFixture(emitted);
  ({ startStdioUpstream } = await import(pathToFileURL(path.join(emitted, 'lib/protected-mcp/service/stdio-upstream.js')).href));
  connectionDirectory = path.join(directory, 'connection with spaces');
  server = http.createServer((request, response) => {
    if (request.headers['x-amz-sso_bearer_token'] !== ACCESS_TOKEN) { response.writeHead(401).end(); return; }
    const role = new URL(request.url, endpoint).searchParams.get('role_name');
    response.end(JSON.stringify({ roleCredentials: {
      accessKeyId: `account-for-${role}`, secretAccessKey: 'role-secret', sessionToken: 'role-token', expiration: EXPIRES_AT,
    } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  endpoint = `http://127.0.0.1:${server.address().port}`;
});
afterEach(async () => {
  vi.useRealTimers();
  for (const { backend, closed } of workers.splice(0)) { backend.close(); await closed; }
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await fs.rm(directory, { recursive: true, force: true });
});

async function start(options = {}) {
  const definition = {
    ...parseDefinition({ name: 'aws', transport: 'stdio', stdio: {
      command: process.execPath, args: ['-e', workerCode], env: options.env ?? {}, awsSso,
    } }),
    id: 'pmcp_0123456789abcdef', revision: 1,
  };
  const backend = await startStdioUpstream({
    definition, credentials: options.credentials ?? credentials,
    store: { connectionDirectory: async () => connectionDirectory },
    resolveExecutable: async () => process.execPath, workerPath: '/usr/bin:/bin',
    awsSsoPortalEndpoint: endpoint, now: options.now ?? Date.now,
  });
  const closed = new Promise((resolve) => backend.onClose(resolve));
  workers.push({ backend, closed });
  return { backend, closed };
}

const request = (backend, message) => new Promise((resolve) => {
  backend.onMessage(resolve);
  backend.send(message);
});

describe('AWS worker credentials', () => {
  it.each([{}, { AWS_PROFILE: 'ops', AWS_MCP_PROXY_PROFILES: 'ops' }, { AWS_PROFILE: 'default' }])(
    'uses private per-session config with explicit environment overrides %j', async (env) => {
      const { backend } = await start({ env: { ...env, AWS_CONFIG_FILE: '/untrusted/config' } });
      const snapshot = await request(backend, 'inspect');
      const config = snapshot.env.AWS_CONFIG_FILE;
      const session = path.dirname(config);
      expect(snapshot.env.AWS_PROFILE).toBe(env.AWS_PROFILE ?? 'read');
      expect(snapshot.env.AWS_MCP_PROXY_PROFILES).toBe(env.AWS_MCP_PROXY_PROFILES ?? 'read,ops,default');
      expect(session.startsWith(path.join(connectionDirectory, 'secrets', 'session-'))).toBe(true);
      expect((await fs.stat(session)).mode & 0o777).toBe(0o700);
      for (const name of await fs.readdir(session)) expect((await fs.stat(path.join(session, name))).mode & 0o777).toBe(0o600);
      expect(JSON.stringify(snapshot)).not.toContain(ACCESS_TOKEN);
      const token = JSON.parse(await fs.readFile(path.join(session, '.aws-sso-token.json'), 'utf8'));
      expect(token.tokens).toEqual(credentials.awsSso.tokens);
      expect(token.client).toBeUndefined();
      expect(await request(backend, 'credentials')).toEqual({ account: `account-for-${env.AWS_PROFILE === 'ops' ? 'Operations' : env.AWS_PROFILE === 'default' ? 'Default' : 'ReadOnly'}` });
    },
  );

  it('keeps another session usable after one worker exits and removes the exited session secrets', async () => {
    const first = await start();
    const second = await start();
    const before = await request(first.backend, 'inspect');
    const other = await request(second.backend, 'inspect');
    expect(other.env.AWS_CONFIG_FILE).not.toBe(before.env.AWS_CONFIG_FILE);
    first.backend.close();
    await first.closed;
    await expect.poll(() => fs.stat(before.env.AWS_CONFIG_FILE).then(() => true, () => false)).toBe(false);
    expect(await request(second.backend, 'credentials')).toEqual({ account: 'account-for-ReadOnly' });
  });

  it('refuses expired credentials and removes the failed session directory', async () => {
    const secretsDirectory = path.join(connectionDirectory, 'secrets');
    await expect.poll(() => fs.readdir(secretsDirectory)).toEqual([]);
    await expect(start({ now: () => EXPIRES_AT })).rejects.toMatchObject({ code: 'authorization_required' });
    expect(await fs.readdir(secretsDirectory)).toEqual([]);
  });

  it('kills the worker at token expiry and releases the deadline timer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let now = EXPIRES_AT - 10_000;
    const { backend, closed } = await start({ now: () => now });
    expect(() => process.kill(backend.pid, 0)).not.toThrow();
    now = EXPIRES_AT;
    await vi.advanceTimersByTimeAsync(10_000);
    await closed;
    expect(() => process.kill(backend.pid, 0)).toThrow();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears the expiry timer when the caller closes the worker early', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { backend, closed } = await start({ now: () => EXPIRES_AT - 10_000 });
    backend.close();
    await closed;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears the expiry timer when the worker exits itself', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { backend, closed } = await start({ now: () => EXPIRES_AT - 10_000 });
    backend.send('exit');
    await closed;
    expect(vi.getTimerCount()).toBe(0);
  });
});
