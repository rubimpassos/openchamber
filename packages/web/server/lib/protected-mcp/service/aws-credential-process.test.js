import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emitServiceFixture } from '../test-support/emitted-service.js';
import { copyTree, sourceFiles } from './install-files.js';

const ACCESS_TOKEN = 'private-sso-access-token';
const EXPIRATION = 4_102_444_800_000;
const roleCredentials = { accessKeyId: 'ASIAEXAMPLE', secretAccessKey: 'private-role-secret', sessionToken: 'private-role-session', expiration: EXPIRATION };
let directory;
let entries;
let server;
let endpoint;
let respond;
let requests;

beforeAll(async () => {
  directory = await fs.mkdtemp('/tmp/opencode/aws-process-');
  const emitted = path.join(directory, 'emitted');
  const installed = path.join(directory, 'installed');
  await emitServiceFixture(emitted);
  await copyTree({ source: emitted, files: await sourceFiles(emitted), target: installed, version: 'test', system: { chown: async () => {} } });
  entries = [emitted, installed].map((root) => path.join(root, 'lib/protected-mcp/service/aws-credential-process.js'));
  server = http.createServer((request, response) => {
    requests.push({ url: request.url, method: request.method, token: request.headers['x-amz-sso_bearer_token'] });
    respond(request, response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  endpoint = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await fs.rm(directory, { recursive: true, force: true });
});

async function runHelper({ installed = true, token = { accessToken: ACCESS_TOKEN, expiresAt: EXPIRATION }, args = ['123456789012', 'ReadOnly'], inspect = async () => {} } = {}) {
  const tokenFile = path.join(directory, 'token.json');
  await fs.writeFile(tokenFile, JSON.stringify({ tokens: token, endpoint }), { mode: 0o600 });
  requests = [];
  const child = spawn(process.execPath, [entries[installed ? 1 : 0], tokenFile, ...args], { env: {}, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const finished = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
  try {
    await inspect(child);
    return await finished;
  } finally {
    if (child.exitCode === null) child.kill();
  }
}

describe('AWS credential_process under plain Node', () => {
  it.each([false, true])('returns only AWS Version 1 credentials with installed=%s', async (installed) => {
    // The provider includes private fields which must never reach the SDK.
    respond = (_request, response) => response.end(JSON.stringify({ roleCredentials: { ...roleCredentials, extra: ACCESS_TOKEN }, accessToken: ACCESS_TOKEN }));
    const result = await runHelper({ installed });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toEqual({
      Version: 1, AccessKeyId: 'ASIAEXAMPLE', SecretAccessKey: 'private-role-secret',
      SessionToken: 'private-role-session', Expiration: '2100-01-01T00:00:00.000Z',
    });
    expect(requests).toEqual([{ method: 'GET', url: '/federation/credentials?account_id=123456789012&role_name=ReadOnly', token: ACCESS_TOKEN }]);
  });

  it('keeps the access token out of the helper argv and environment', async () => {
    let release;
    const received = new Promise((resolve) => {
      respond = (_request, response) => {
        release = () => response.end(JSON.stringify({ roleCredentials }));
        resolve();
      };
    });
    const result = await runHelper({ inspect: async (child) => {
      await received;
      try {
        const [argv, environment] = await Promise.all([
          fs.readFile(`/proc/${child.pid}/cmdline`, 'utf8'),
          fs.readFile(`/proc/${child.pid}/environ`, 'utf8'),
        ]);
        expect(argv).not.toContain(ACCESS_TOKEN);
        expect(environment).toBe('');
      } finally { release(); }
    } });
    expect(result.code).toBe(0);
  });

  it.each([
    { accessToken: ACCESS_TOKEN, expiresAt: 1 },
    { accessToken: ACCESS_TOKEN, expiresAt: '2100-01-01T00:00:00Z' },
    { accessToken: '', expiresAt: EXPIRATION },
  ])('refuses an expired or invalid token before contacting the portal', async (token) => {
    respond = (_request, response) => response.end(JSON.stringify({ roleCredentials }));
    const result = await runHelper({ token });
    expect(result).toEqual({ code: 1, stdout: '', stderr: 'aws_credentials_unavailable\n' });
    expect(requests).toEqual([]);
  });

  it.each([
    { status: 401, body: JSON.stringify({ message: ACCESS_TOKEN }) },
    { status: 302, body: ACCESS_TOKEN },
    { status: 200, body: `${ACCESS_TOKEN} invalid json` },
    { status: 200, body: JSON.stringify({ roleCredentials: { ...roleCredentials, expiration: 0 } }) },
    { status: 200, body: JSON.stringify({ roleCredentials: { ...roleCredentials, sessionToken: null } }) },
    { status: 200, body: JSON.stringify({ roleCredentials, extra: 'x'.repeat(64 * 1024) }) },
  ])('redacts portal failures and refuses redirects for status $status', async ({ status, body }) => {
    respond = (request, response) => {
      if (request.url === '/redirected') { response.end(JSON.stringify({ roleCredentials })); return; }
      response.writeHead(status, { location: `${endpoint}/redirected` });
      response.end(body);
    };
    const result = await runHelper();
    expect(result).toEqual({ code: 1, stdout: '', stderr: 'aws_credentials_unavailable\n' });
    expect(requests).toHaveLength(1);
  });

  it('bounds a portal request that never finishes', async () => {
    respond = () => {};
    const result = await runHelper();
    expect(result).toEqual({ code: 1, stdout: '', stderr: 'aws_credentials_unavailable\n' });
    expect(requests).toHaveLength(1);
  }, 20_000);
});
