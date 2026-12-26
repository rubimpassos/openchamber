import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAdminSocketClient } from '../test-support/admin-socket-client.js';
import { engineSession, startService } from '../test-support/fixtures.js';
import { startHttpFixture } from '../test-support/http-fixture.js';
import { parseDefinition } from './definitions.js';
import { createOAuth } from './oauth.js';
import { startStdioUpstream } from './stdio-upstream.js';
import { openStore } from './store.js';

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const ACCOUNT = 'owner+work@example.test';
const ACCOUNT_FILE = 'owner%2Bwork@example.test.json';
const CLIENT_SECRET = 'fixture-client-secret-never-delivered';
const CALLBACK = 'https://app.example/api/protected-mcp/oauth/callback';

// Stands in for workspace-mcp: it reads its credential directory at every request and answers with what it found.
const WORKER = `
const fs = require('node:fs');
const path = require('node:path');
const report = () => {
  const directory = process.env.WORKSPACE_MCP_CREDENTIALS_DIR;
  const files = fs.readdirSync(directory).filter((name) => name.endsWith('.json'));
  const file = path.join(directory, files[0]);
  return { directory, files, account: process.env.USER_GOOGLE_EMAIL, directoryMode: fs.statSync(directory).mode & 0o777,
    fileMode: fs.statSync(file).mode & 0o777, credentials: JSON.parse(fs.readFileSync(file, 'utf8')) };
};
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: report() }) + '\\n');
});
process.stdin.on('end', () => process.exit(0));
`;

const definitionFor = (server, { command = '/opt/fixture/bin/workspace-mcp', args = ['--single-user'] } = {}) => ({
  name: 'google',
  transport: 'stdio',
  stdio: {
    command,
    args,
    env: { WORKSPACE_MCP_CREDENTIALS_DIR: { oauth: 'workspace-mcp' }, USER_GOOGLE_EMAIL: { oauth: 'account' }, WORKSPACE_MCP_LOG_LEVEL: 'WARNING' },
    oauth: {
      issuer: `${server.origin}/as`, scopes: ['openid', 'email', 'read'], clientId: 'fixture-client', clientSecret: { secret: 'client_secret' },
      authorizationParams: { access_type: 'offline', prompt: 'consent' },
    },
  },
});

async function authorizationServer(idTokenEmail) {
  const server = await startHttpFixture({ oauth: true });
  cleanups.push(server.close);
  server.state.idTokenEmail = idTokenEmail;
  return server;
}

/** Follows the authorization address the way a browser that approves at once would, up to the callback. */
async function approve(authorizationUrl) {
  const consent = await fetch(authorizationUrl, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
  return new URL(consent.headers.get('location'));
}

/** A store with the connection signed in, and sessions whose worker runs the stand-in above. */
async function signedIn({ idTokenEmail = ACCOUNT } = {}) {
  const server = await authorizationServer(idTokenEmail);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'protected-mcp-stdio-oauth-'));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const store = await openStore({ stateDir: path.join(root, 'state') });
  cleanups.push(() => store.close());
  const clock = { now: Date.now() };
  const now = () => clock.now;
  const oauth = createOAuth({ store, now });
  const definition = parseDefinition(definitionFor(server, { command: '/opt/fixture/bin/node', args: ['-e', WORKER] }));
  const { connection } = await store.apply({ kind: 'create', definition, secrets: { client_secret: CLIENT_SECRET } });
  const flow = await oauth.start({ id: connection.id, expectedRevision: connection.revision, redirectUri: CALLBACK });
  const callback = await approve(flow.url);
  expect((await oauth.complete(Object.fromEntries(callback.searchParams))).outcome).toBe('authorized');
  const stored = store.get(connection.id);
  const tokens = () => store.credentialsFor(store.get(connection.id)).oauth.tokens;
  const start = async () => {
    const backend = await startStdioUpstream({
      definition: stored, credentials: store.credentialsFor(stored), store, oauth, now,
      resolveExecutable: async () => process.execPath, workerPath: '/usr/local/bin:/usr/bin:/bin',
    });
    const answers = new Map();
    backend.onMessage((message) => answers.get(message.id)?.(message));
    const closed = new Promise((resolve) => { backend.onClose(resolve); });
    cleanups.push(() => { backend.close(); return closed; });
    let id = 0;
    const call = () => new Promise((resolve) => {
      id += 1;
      answers.set(id, resolve);
      backend.send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'report', arguments: {} } });
    });
    return { backend, call };
  };
  return { server, store, connection: stored, clock, tokens, start };
}

describe('stdio OAuth sign-in through the service', () => {
  it('answers with the authorization_required tool until the first sign-in, without starting a worker', async () => {
    // Given a stdio OAuth connection nobody signed in to.
    const server = await authorizationServer(ACCOUNT);
    const fixture = await startService();
    cleanups.push(fixture.close);
    const admin = createAdminSocketClient(fixture.adminSocketPath);
    const { connection } = await admin.create(definitionFor(server), { client_secret: CLIENT_SECRET });
    // When the agent opens a session.
    const session = engineSession(fixture.engineSocketPath, connection.id);
    await session.next();
    session.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
    const initialized = (await session.response(1)).message;
    session.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const tools = (await session.response(2)).message.result.tools;
    await session.close();
    // Then it learns that the owner must sign in, and no worker ran.
    expect(connection.credential).toBe('authorization_required');
    expect(initialized.result.instructions).toContain('needs authorization');
    expect(tools.map((tool) => tool.name)).toEqual(['authorization_required']);
    expect(await fs.readdir(path.join(fixture.stateDir, 'connections')).catch(() => [])).toEqual([]);
  });

  it('signs in at the OpenChamber callback with the configured parameters and no resource, and names the account', async () => {
    // Given a stdio OAuth connection with a registered client.
    const server = await authorizationServer(ACCOUNT);
    const fixture = await startService();
    cleanups.push(fixture.close);
    const admin = createAdminSocketClient(fixture.adminSocketPath);
    const { connection } = await admin.create(definitionFor(server), { client_secret: CLIENT_SECRET });
    // When the owner starts the sign-in and the browser comes back to the public callback.
    const flow = await admin.oauthStart(connection.id, connection.revision, CALLBACK);
    const callback = await approve(flow.authorizationUrl);
    const finished = await admin.oauthComplete(Object.fromEntries(callback.searchParams));
    const { connection: view } = await admin.get(connection.id);
    // Then
    expect(`${callback.origin}${callback.pathname}`).toBe(CALLBACK);
    expect(finished).toEqual({ type: 'oauth-completed', outcome: 'authorized', name: 'google' });
    expect(server.seen.registrations).toBe(0);
    expect(server.seen.authorizeRequests).toEqual([expect.objectContaining({
      access_type: 'offline', prompt: 'consent', client_id: 'fixture-client', redirect_uri: CALLBACK, scope: 'openid email read', code_challenge_method: 'S256',
    })]);
    expect(server.seen.authorizeRequests[0]).not.toHaveProperty('resource');
    expect(view).toMatchObject({ credential: 'authorized', oauth: { authorized: true, account: ACCOUNT } });
    const shown = JSON.stringify(view);
    for (const secret of [...server.state.accessTokens, ...server.state.refreshTokens.keys(), CLIENT_SECRET]) expect(shown).not.toContain(secret);
  });
});

describe('stdio OAuth delivery to the worker', () => {
  it('writes only the access token where workspace-mcp reads it, out of the arguments and the environment', async () => {
    // Given a signed-in connection.
    const { server, store, connection, tokens, start } = await signedIn();
    const grant = tokens();
    // When a session starts its worker and the worker reads its credential directory.
    const { backend, call } = await start();
    const { result } = await call();
    const visible = await Promise.all(['cmdline', 'environ'].map((name) => fs.readFile(`/proc/${backend.pid}/${name}`, 'utf8')));
    // Then one private file of this session, named after the account, holds the access token and nothing that renews it.
    expect(path.dirname(path.dirname(result.directory))).toBe(path.join(await store.connectionDirectory(connection.id), 'secrets'));
    expect(result.files).toEqual([ACCOUNT_FILE]);
    expect([result.directoryMode, result.fileMode]).toEqual([0o700, 0o600]);
    expect(result.credentials).toEqual({
      token: grant.accessToken, refresh_token: null, token_uri: `${server.origin}/as/token`, client_id: 'fixture-client', client_secret: null,
      scopes: ['read'], expiry: new Date(grant.expiresAt).toISOString().slice(0, 19),
    });
    expect(result.account).toBe(ACCOUNT);
    for (const secret of [grant.accessToken, grant.refreshToken, CLIENT_SECRET]) expect(visible.join('\n')).not.toContain(secret);
  });

  it('renews a token that would expire within five minutes before the worker starts', async () => {
    // Given a grant two minutes from its expiry.
    const { server, clock, tokens, start } = await signedIn();
    const signedInToken = tokens().accessToken;
    clock.now = tokens().expiresAt - 2 * 60_000;
    // When a session starts, before any request reaches its worker.
    const { backend } = await start();
    const environment = (await fs.readFile(`/proc/${backend.pid}/environ`, 'utf8')).split('\0');
    const directory = environment.find((entry) => entry.startsWith('WORKSPACE_MCP_CREDENTIALS_DIR='))?.slice('WORKSPACE_MCP_CREDENTIALS_DIR='.length);
    const written = JSON.parse(await fs.readFile(path.join(directory, ACCOUNT_FILE), 'utf8'));
    // Then the worker starts with a renewed token.
    expect(server.seen.refreshes).toBe(1);
    expect(written.token).toBe(tokens().accessToken);
    expect(written.token).not.toBe(signedInToken);
  });

  it('renews the file before a request reaches the worker, and answers needs authorization once it cannot', async () => {
    // Given a running worker.
    const { server, store, connection, clock, tokens, start } = await signedIn();
    const { call } = await start();
    const first = (await call()).result.credentials.token;
    // When the token nears its expiry, and the renewal answer names no account.
    server.state.idTokenEmail = null;
    clock.now = tokens().expiresAt - 60_000;
    const renewed = (await call()).result;
    // Then the worker read the renewed token from the same account's file.
    expect(server.seen.refreshes).toBe(1);
    expect(renewed.credentials.token).toBe(tokens().accessToken);
    expect(renewed.credentials.token).not.toBe(first);
    expect(renewed.files).toEqual([ACCOUNT_FILE]);
    // When the authorization server refuses the grant after the token expired.
    server.state.rejectRefresh = true;
    clock.now = tokens().expiresAt + 1;
    const refused = await call();
    // Then the service answers instead of the worker, and the connection needs a sign-in.
    expect(refused.result).toBeUndefined();
    expect(refused.error).toEqual({ code: -32001, message: expect.stringContaining('needs authorization') });
    expect(store.credentialState(store.get(connection.id))).toBe('authorization_required');
  });

  it('starts no worker when the sign-in named no account', async () => {
    // Given a sign-in whose token answers carried no ID token.
    const { start } = await signedIn({ idTokenEmail: null });
    // When a session starts, then it fails before the worker runs.
    await expect(start()).rejects.toMatchObject({ code: 'oauth_account_unknown' });
  });
});
