import fs from 'node:fs/promises';
import http from 'node:http';
import express from 'express';
import { afterEach, expect, it } from 'vitest';
import { createBotIsolatedToolInbox, registerBotIsolatedToolRoutes } from './isolated-tools.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import {
  BOT_WORK_SPACE_INBOX_ROUTE, createBotWorkSpaceInbox, createBotWorkSpaceInboxTransport,
  registerBotWorkSpaceInboxRoutes,
} from './work-space-inbox.js';

const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const call = {
  sessionId: 'ses_work', callId: 'call_auxiliary',
  parameters: { prompt: 'Read the local fixture.', ownWork: true, returnResult: true, model: 'provider/model', agent: 'reader', variant: 'high' },
};
const reply = { ok: true, result: { sessionId: 'ses_auxiliary', resultDelivery: 'scheduled' } };
const id = digestMutationInput({ sessionId: call.sessionId, callId: call.callId });
const pending = { id, request: call };
const fixture = async () => {
  const dataDir = await fs.mkdtemp('/tmp/opencode/work-space-inbox-');
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  const announced = Promise.withResolvers();
  const build = () => createBotWorkSpaceInbox({ dataDir, onPending: announced.resolve });
  return { dataDir, build, announced: announced.promise };
};
const listen = async (app) => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}`;
};

it('persists exact auxiliary parameters before waking and replays immutable settlement after restart', async () => {
  const f = await fixture(); const inbox = f.build();
  const waiting = inbox.request(call);
  expect(await f.announced).toEqual({ sessionId: call.sessionId, requestId: id });
  expect(await f.build().pending(call.sessionId)).toEqual({ requests: [pending] });

  await inbox.settle({ ...pending, reply });

  expect(await waiting).toEqual(reply.result);
  expect(await f.build().request(call)).toEqual(reply.result);
  expect(await f.build().pending(call.sessionId)).toEqual({ requests: [] });
  expect(await inbox.settle({ ...pending, reply })).toEqual({ settled: true });
  await expect(inbox.request({ ...call, parameters: { ...call.parameters, prompt: 'Changed' } }))
    .rejects.toMatchObject({ code: 'BOT_ISOLATED_TOOL_CHANGED' });
  await expect(inbox.settle({ ...pending, reply: { ok: true, result: {} } }))
    .rejects.toMatchObject({ code: 'BOT_ISOLATED_TOOL_CHANGED' });
});

it('keeps aborted pending calls recoverable and replays an owner refusal without executing again', async () => {
  const f = await fixture(); const controller = new AbortController(); const inbox = f.build();
  const waiting = inbox.request(call, { signal: controller.signal });
  await f.announced;

  controller.abort(new Error('Fixture stopped'));

  await expect(waiting).rejects.toThrow('Fixture stopped');
  const restarted = f.build();
  expect(await restarted.pending(call.sessionId)).toEqual({ requests: [pending] });
  await restarted.settle({ ...pending, reply: { ok: false, error: { code: 'BOT_WORK_GRANT_REQUIRED', status: 403, state: 'refused' } } });
  await expect(restarted.request(call)).rejects.toMatchObject({ code: 'BOT_WORK_GRANT_REQUIRED', status: 403, state: 'refused' });
});

it('joins concurrent identical calls and accepts settlement during the pending announcement', async () => {
  const f = await fixture();
  const inbox = createBotWorkSpaceInbox({ dataDir: f.dataDir, onPending: async () => {
    await inbox.settle({ ...pending, reply });
  } });

  const results = await Promise.all([inbox.request(call), inbox.request(call)]);

  expect(results).toEqual([reply.result, reply.result]);
});

it.each([
  { ...call, callId: '' },
  { ...call, parameters: { ...call.parameters, ownWork: false } },
  { ...call, parameters: { ...call.parameters, returnResult: false } },
  { ...call, parameters: { ...call.parameters, action: 'session.send' } },
  { ...call, parameters: { ...call.parameters, projectId: 'another-project' } },
  { ...call, parameters: { ...call.parameters, directory: '/another/location' } },
  { ...call, parameters: { ...call.parameters, baseUrl: 'http://fixture.invalid' } },
  { ...call, input: {}, action: 'session.create' },
])('refuses malformed or authority-bearing call %# before announcing', async (malformed) => {
  const f = await fixture(); let announcements = 0;
  const inbox = createBotWorkSpaceInbox({ dataDir: f.dataDir, onPending: () => { announcements++; } });

  await expect(inbox.request(malformed)).rejects.toThrow();

  expect(announcements).toBe(0);
  expect(await inbox.pending(call.sessionId)).toEqual({ requests: [] });
});

it('refuses changed pending calls and receipts naming absent or different durable requests', async () => {
  const f = await fixture(); const inbox = f.build(); const waiting = inbox.request(call);
  await f.announced;
  const changed = { ...call, parameters: { ...call.parameters, model: 'other/model' } };
  const absent = { ...call, callId: 'absent' };

  for (const settlement of [
    { ...pending, request: changed, reply },
    { ...pending, id: '0'.repeat(64), reply },
    { id: digestMutationInput({ sessionId: absent.sessionId, callId: absent.callId }), request: absent, reply },
  ]) await expect(inbox.settle(settlement)).rejects.toMatchObject({ code: 'BOT_ISOLATED_TOOL_CHANGED' });
  await expect(inbox.request(changed)).rejects.toMatchObject({ code: 'BOT_ISOLATED_TOOL_CHANGED' });

  expect(await inbox.pending(call.sessionId)).toEqual({ requests: [pending] });
  await inbox.settle({ ...pending, reply });
  expect(await waiting).toEqual(reply.result);
});

it('keeps legacy tool records independent from work calls with the same stable identity', async () => {
  const f = await fixture(); const inbox = f.build(); const legacyAnnounced = Promise.withResolvers();
  const legacy = createBotIsolatedToolInbox({ dataDir: f.dataDir, onPending: legacyAnnounced.resolve });
  const legacyCall = { sessionId: call.sessionId, callId: call.callId, action: 'jira.comment', input: { body: 'Fixture' } };
  const waiting = inbox.request(call); const legacyWaiting = legacy.request(legacyCall);
  await Promise.all([f.announced, legacyAnnounced.promise]);

  await legacy.settle({ id, request: legacyCall, reply: { ok: true, result: { id: 'comment' } } });

  expect(await legacyWaiting).toEqual({ id: 'comment' });
  expect(await inbox.pending(call.sessionId)).toEqual({ requests: [pending] });
  await inbox.settle({ ...pending, reply });
  expect(await waiting).toEqual(reply.result);
});

it('pulls and settles over a distinct authenticated private route bound by trusted transport', async () => {
  const f = await fixture(); const inbox = f.build(); const app = express(); let inside = true;
  app.use('/api', (req, res, next) => req.headers['x-fixture-owner'] === 'yes' ? next() : res.sendStatus(401));
  registerBotWorkSpaceInboxRoutes(app, { inbox, isInsideSpace: () => inside });
  registerBotIsolatedToolRoutes(app, { inbox: createBotIsolatedToolInbox({ dataDir: f.dataDir, onPending: () => {} }), isInsideSpace: () => inside });
  const origin = await listen(app);
  const transport = createBotWorkSpaceInboxTransport({ fetchImpl: (url, init) =>
    fetch(`${origin}${new URL(url).pathname}${new URL(url).search}`, { ...init, headers: { ...init?.headers, 'x-fixture-owner': 'yes' } }) });
  const waiting = inbox.request(call); await f.announced;

  expect(await transport.pending(call.sessionId)).toEqual({ requests: [pending] });
  expect(await transport.pending('ses_sibling')).toEqual({ requests: [] });
  expect((await fetch(`${origin}${BOT_WORK_SPACE_INBOX_ROUTE}?sessionId=${call.sessionId}`)).status).toBe(401);
  expect(await (await fetch(`${origin}/api/openchamber/bots/isolated-tools?sessionId=${call.sessionId}`,
    { headers: { 'x-fixture-owner': 'yes' } })).json()).toEqual({ requests: [] });
  expect(await transport.settle({ ...pending, reply })).toEqual({ settled: true });

  expect(await waiting).toEqual(reply.result);
  inside = false;
  await expect(transport.pending(call.sessionId)).rejects.toMatchObject({ code: 'BOT_WORK_SPACE_INBOX_UNAVAILABLE' });
  expect((await fetch(`${origin}${BOT_WORK_SPACE_INBOX_ROUTE}/settle`, { method: 'POST',
    headers: { 'x-fixture-owner': 'yes', 'content-type': 'application/json' }, body: JSON.stringify({ ...pending, reply }) })).status).toBe(403);
});

it.each([
  { requests: [{ ...pending, id: '0'.repeat(64) }] },
  { requests: [pending, pending] },
  { requests: [{ id: digestMutationInput({ sessionId: 'other', callId: call.callId }), request: { ...call, sessionId: 'other' } }] },
  { requests: [{ ...pending, request: { ...call, parameters: { ...call.parameters, projectId: 'untrusted' } } }] },
  { requests: Array(101).fill(pending) },
  {},
])('refuses an invalid pulled page %# before exposing any calls to the owner', async (page) => {
  const app = express(); app.get(BOT_WORK_SPACE_INBOX_ROUTE, (_req, res) => res.json(page));
  const origin = await listen(app);
  const transport = createBotWorkSpaceInboxTransport({ fetchImpl: (url, init) =>
    fetch(`${origin}${new URL(url).pathname}`, init) });

  await expect(transport.pending(call.sessionId)).rejects.toThrow();
});

it('propagates transport failure and refuses an unacknowledged settlement', async () => {
  const app = express();
  app.get(BOT_WORK_SPACE_INBOX_ROUTE, (_req, res) => res.sendStatus(503));
  app.post(`${BOT_WORK_SPACE_INBOX_ROUTE}/settle`, (_req, res) => res.json({ settled: false }));
  const origin = await listen(app);
  const transport = createBotWorkSpaceInboxTransport({ fetchImpl: (url, init) =>
    fetch(`${origin}${new URL(url).pathname}`, init) });

  await expect(transport.pending(call.sessionId)).rejects.toMatchObject({ code: 'BOT_WORK_SPACE_INBOX_UNAVAILABLE' });
  await expect(transport.settle({ ...pending, reply })).rejects.toThrow();
  await expect(transport.pending(call.sessionId, AbortSignal.abort(new Error('cancelled')))).rejects.toThrow('cancelled');
});
