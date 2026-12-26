import fs from 'node:fs/promises';
import net from 'node:net';
import express from 'express';
import request from 'supertest';
import { afterEach, expect, it, vi } from 'vitest';
import { registerProtectedMcpRoutes } from './routes.js';
import { registerAuthAndAccessRoutes, registerCommonRequestMiddleware } from '../server-frame/core-routes.js';
import { createUiAuth } from '../ui-auth/ui-auth.js';

const cleanups = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const id = 'pmcp_0123456789abcdef';
const attempt = 'a'.repeat(22);
const startPath = `/api/protected-mcp/connections/${id}/aws-sso`;
const pollPath = `/api/protected-mcp/aws-sso/attempts/${attempt}`;
const started = {
  type: 'aws-sso-started', attempt,
  verificationUriComplete: 'https://device.sso.us-east-1.amazonaws.com/?user_code=ABCD-EFGH',
  userCode: 'ABCD-EFGH', expiresAt: 1_800_000_000_000,
};
async function fixture(onFrame, { platform = 'linux', supported = true, auth = false } = {}) {
  const root = await fs.mkdtemp('/tmp/opencode/aws-sso-routes-');
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const sockets = new Set();
  const received = [];
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      if (!buffer.includes('\n')) return;
      const frame = JSON.parse(buffer.split('\n')[0]);
      received.push(frame);
      onFrame(frame, socket);
    });
  });
  const adminSocket = `${root}/admin.sock`;
  await new Promise((resolve) => server.listen(adminSocket, resolve));
  cleanups.push(() => new Promise((resolve) => { for (const socket of sockets) socket.destroy(); server.close(resolve); }));
  const config = `${root}/client.json`;
  await fs.writeFile(config, JSON.stringify({ version: 1, socket: `${root}/missing.sock`, adminSocket, relay: ['/relay'] }));
  const app = express();
  registerCommonRequestMiddleware(app, { express });
  if (auth) {
    const controller = createUiAuth({ password: 'synthetic-aws-sso-password' });
    cleanups.push(() => controller.dispose());
    registerAuthAndAccessRoutes(app, { express, uiAuthController: controller, tunnelAuthController: { classifyRequestScope: () => 'local' } });
  }
  registerProtectedMcpRoutes(app, {
    dataDir: `${root}/data`, platform, isSupported: () => supported,
    resolveOptionalProjectDirectory: async () => ({ directory: null }),
    listOrdinaryMcpNames: () => [], env: { OPENCHAMBER_PROTECTED_MCP_CLIENT_CONFIG: config },
  });
  return { http: request(app), received };
}

it('starts AWS SSO with the selected revision and returns only public sign-in fields', async () => {
  const secret = 'synthetic-device-code-never-returned';
  const f = await fixture((_frame, socket) => socket.end(`${JSON.stringify({ ...started, deviceCode: secret, clientSecret: secret })}\n`));
  const answer = await f.http.post(startPath).send({ expectedRevision: 7, deviceCode: secret });
  expect(answer.status).toBe(200);
  expect(answer.headers['cache-control']).toBe('no-store');
  expect(answer.body).toEqual({
    attempt, verificationUriComplete: started.verificationUriComplete,
    userCode: 'ABCD-EFGH', expiresAt: 1_800_000_000_000,
  });
  expect(f.received).toEqual([{ type: 'aws-sso-start', id, expectedRevision: 7 }]);
});

it.each([
  { status: 'pending' }, { status: 'unknown' },
  ...['authorized', 'aws_sso_expired', 'aws_sso_denied', 'aws_sso_connection_changed', 'aws_sso_exchange_failed']
    .map((outcome) => ({ status: 'done', outcome })),
])('returns the AWS SSO attempt result %j without the socket discriminator', async (result) => {
  const f = await fixture((_frame, socket) => socket.end(`${JSON.stringify({ type: 'aws-sso-attempt', ...result })}\n`));
  const answer = await f.http.get(pollPath);
  expect(answer.status).toBe(200);
  expect(answer.headers['cache-control']).toBe('no-store');
  expect(answer.body).toEqual(result);
  expect(f.received).toEqual([{ type: 'aws-sso-attempt', attempt }]);
});

it.each([{}, { expectedRevision: '1' }, { expectedRevision: 1.5 }, { expectedRevision: Number.MAX_SAFE_INTEGER + 1 }])(
  'refuses an invalid AWS SSO revision before opening the admin socket: %j', async (body) => {
    const f = await fixture((_frame, socket) => socket.end(`${JSON.stringify(started)}\n`));
    const answer = await f.http.post(startPath).send(body);
    expect(answer.status).toBe(400);
    expect(answer.body.code).toBe('invalid_request');
    expect(f.received).toEqual([]);
  },
);

it.each([
  ['json', '{broken synthetic-secret', 400, 'invalid_request'],
  ['form', 'expectedRevision=1', 400, 'invalid_request'],
  ['json', JSON.stringify({ expectedRevision: 1, padding: 'x'.repeat(1024 * 1024) }), 413, 'body_too_large'],
])('preserves the JSON body boundary for AWS SSO with %s content', async (contentType, body, status, code) => {
  const output = [];
  vi.spyOn(console, 'error').mockImplementation((...args) => output.push(args));
  const f = await fixture((_frame, socket) => socket.end(`${JSON.stringify(started)}\n`));
  const answer = await f.http.post(startPath).type(contentType).send(body);
  expect(answer.status).toBe(status);
  expect(answer.body.code).toBe(code);
  expect(JSON.stringify([answer.body, output])).not.toContain('synthetic-secret');
  expect(f.received).toEqual([]);
});

it.each([
  ['darwin', true, 'unsupported_platform'], ['win32', true, 'unsupported_platform'],
  ['linux', false, 'external_opencode'],
])('refuses both AWS SSO routes on %s with supported=%s', async (platform, supported, code) => {
  const f = await fixture((_frame, socket) => socket.end(`${JSON.stringify(started)}\n`), { platform, supported });
  const answers = await Promise.all([f.http.post(startPath).send({ expectedRevision: 1 }), f.http.get(pollPath)]);
  expect(answers.map((answer) => [answer.status, answer.body.code])).toEqual([[501, code], [501, code]]);
  expect(f.received).toEqual([]);
});

it.each(['start', 'poll'])('requires an owner session for AWS SSO %s', async (operation) => {
  const f = await fixture((_frame, socket) => socket.end(`${JSON.stringify(started)}\n`), { auth: true });
  const call = operation === 'start' ? f.http.post(startPath).send({ expectedRevision: 1 }) : f.http.get(pollPath);
  const answer = await call.set('Accept', 'application/json').set('Authorization', `Bearer ${Buffer.alloc(32, 5).toString('base64url')}`);
  expect(answer.status).toBe(401);
  expect(f.received).toEqual([]);
});

it('preserves the broker revision-conflict refusal for AWS SSO start', async () => {
  const f = await fixture((_frame, socket) => socket.end('{"type":"error","status":409,"code":"revision_conflict","message":"revision_conflict"}\n'));
  const answer = await f.http.post(startPath).send({ expectedRevision: 2 });
  expect(answer.status).toBe(409);
  expect(answer.body).toEqual({ code: 'revision_conflict', error: 'revision_conflict' });
});

it.each([['start', 30_001], ['poll', 15_001]])('allows the AWS network budget for %s', async (operation, elapsed) => {
  const reached = Promise.withResolvers();
  const f = await fixture((_frame, socket) => reached.resolve(socket));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const call = operation === 'start' ? f.http.post(startPath).send({ expectedRevision: 1 }) : f.http.get(pollPath);
  const pending = call.then((answer) => answer);
  const socket = await reached.promise;
  await vi.advanceTimersByTimeAsync(elapsed);
  socket.end(`${JSON.stringify(operation === 'start' ? started : { type: 'aws-sso-attempt', status: 'pending' })}\n`);
  expect((await pending).status).toBe(200);
});

it.each([['start', 35_000], ['poll', 20_000]])('bounds a silent AWS SSO %s request', async (operation, deadline) => {
  const reached = Promise.withResolvers();
  const f = await fixture(() => reached.resolve());
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const call = operation === 'start' ? f.http.post(startPath).send({ expectedRevision: 1 }) : f.http.get(pollPath);
  const pending = call.then((answer) => answer);
  await reached.promise;
  await vi.advanceTimersByTimeAsync(deadline);
  const answer = await pending;
  expect(answer.status).toBe(504);
  expect(answer.body.code).toBe('service_timeout');
});
