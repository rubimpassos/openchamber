import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createMainCallbackFixture } from './agent-execution-main.test-support.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';

const receiptFile = (f) => path.join(f.deps.dataDir, 'bots/agent-main-executions',
  `${digestMutationInput({ sessionId: f.main.sessionId })}.json`);
const callback = (f, change = {}) => fetch(`${f.callback.origin}/api/openchamber/agent-tool`, {
  method: 'POST', headers: { authorization: `Bearer ${f.env.OPENCHAMBER_AGENT_TOOL_TOKEN}`, 'content-type': 'application/json' },
  body: JSON.stringify({ sessionID: f.main.sessionId, callID: 'call_context', tool: 'openchamber',
    input: { action: 'session.create', ...f.parameters }, ...change }),
}).then((response) => response.json());

it('binds the generated authenticated main callback to the shared execution inbox and configured agent Chats root', async () => {
  const f = await createMainCallbackFixture();
  const running = f.invoke(f.main.sessionId, f.parameters);
  await f.waitForMain(running);
  const entry = (await f.owner.inbox.pending(f.bot.id)).requests[0];

  expect(path.dirname(f.main.directory)).toBe(path.join(f.deps.chatsDir, 'bots'));
  expect(entry.request.sessionId).toBe(f.main.sessionId);
  expect(entry.request.callId).toBe('call_main_create');
  expect(entry.request.parameters).toEqual({ ...f.parameters, action: 'session.create' });
  expect(f.sessions.get(f.main.sessionId).metadata.openchamber.botMainCreatePending).toBe(entry.id);
  await f.owner.inbox.settle(f.bot.id, { ...entry, reply: { ok: true, result: f.result } });
  expect(await running).toMatchObject({ ok: true, action: 'session.create', data: f.result });
  expect(f.ordinaryCalls()).toBe(0);
  expect(f.created.map(({ id }) => id)).toEqual([f.main.sessionId]);
});

it('keeps ordinary authenticated native creation on the existing control/session service when its own main record is absent', async () => {
  const f = await createMainCallbackFixture();
  const reply = await f.invoke(f.ordinaryCaller.sessionId, {
    projectId: 'alpha', prompt: 'Read the ordinary fixture.', model: 'test/model',
  }, 'call_ordinary');

  expect(reply).toMatchObject({ ok: true, data: { projectId: 'alpha', promptDispatched: true } });
  expect(f.ordinary.prompts).toContainEqual(expect.objectContaining({
    sessionId: reply.data.sessionId, text: 'Read the ordinary fixture.',
  }));
  expect(f.ordinary.records.get(reply.data.sessionId).metadata?.openchamber?.automation).toBeUndefined();
  expect(f.ordinaryCalls()).toBe(1);
  expect(f.hints).toEqual([]);
  expect(await f.owner.inbox.pending(f.bot.id)).toEqual({ requests: [] });
});

it.each([{ contextSessionId: 'ses_other' }, { callID: undefined }, { sessionID: undefined }])(
  'refuses incomplete or mismatched managed caller context %# without ordinary creation', async (change) => {
    const f = await createMainCallbackFixture();
    expect(await callback(f, change)).toMatchObject({ ok: false, error: { message: 'BOT_MAIN_CALLER_REQUIRED' } });
    expect(f.ordinaryCalls()).toBe(0);
    expect(f.hints).toEqual([]);
    expect(f.created).toHaveLength(1);
  });

it.each(['malformed receipt', 'allocating receipt', 'unavailable native read', 'missing native session'])(
  'does not fall through to ordinary creation for a claimed main with %s', async (condition) => {
    const f = await createMainCallbackFixture();
    if (condition === 'malformed receipt') await fs.writeFile(receiptFile(f), '{"request":');
    if (condition === 'allocating receipt') {
      const saved = JSON.parse(await fs.readFile(receiptFile(f), 'utf8'));
      await fs.writeFile(receiptFile(f), JSON.stringify({ ...saved, state: 'allocating' }));
    }
    if (condition === 'unavailable native read') f.controls.readStatus = 503;
    if (condition === 'missing native session') f.sessions.delete(f.main.sessionId);

    expect(await f.invoke(f.main.sessionId, f.parameters)).toMatchObject({ ok: false });
    expect(f.ordinaryCalls()).toBe(0);
    expect(f.hints).toEqual([]);
    expect(f.created).toHaveLength(1);
  });

it('uses the existing agent-tool session abort and retains the captured request for later settlement', async () => {
  const f = await createMainCallbackFixture();
  const running = f.invoke(f.main.sessionId, f.parameters);
  await f.waitForMain(running);
  expect(f.runtime.abortSession(f.main.sessionId)).toBe(1);
  expect(await running).toMatchObject({ ok: false });
  const entry = (await f.owner.inbox.pending(f.bot.id)).requests[0];
  await f.owner.inbox.settle(f.bot.id, { ...entry, reply: { ok: true, result: f.result } });
  expect(await f.invoke(f.main.sessionId, f.parameters)).toMatchObject({ ok: true, data: f.result });
  expect(f.hints).toHaveLength(1);
  expect(f.ordinaryCalls()).toBe(0);
});

it('cancels and drains main waits on execution shutdown, then replays the same settled call after reconstruction', async () => {
  const f = await createMainCallbackFixture();
  const running = f.invoke(f.main.sessionId, f.parameters);
  await f.waitForMain(running);
  const entry = (await f.owner.inbox.pending(f.bot.id)).requests[0];

  await f.execution().stop();
  expect(await running).toMatchObject({ ok: false });
  await f.restart();
  expect(await f.owner.inbox.pending(f.bot.id)).toEqual({ requests: [entry] });
  await f.owner.inbox.settle(f.bot.id, { ...entry, reply: { ok: true, result: f.result } });
  expect(await f.invoke(f.main.sessionId, f.parameters)).toMatchObject({ ok: true, data: f.result });
  expect(f.hints).toHaveLength(1);
  expect(f.ordinaryCalls()).toBe(0);
  expect(f.created).toHaveLength(1);
});

it('propagates shutdown cancellation into the canonical SDK read before inbox persistence', async () => {
  const f = await createMainCallbackFixture();
  const reading = Promise.withResolvers(); const disconnected = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.controls.beforeRead = async (_req, res) => {
    reading.resolve();
    await Promise.race([release.promise,
      new Promise((resolve) => res.once('close', () => { disconnected.resolve(); resolve(); }))]);
  };
  const running = f.invoke(f.main.sessionId, f.parameters);
  await reading.promise;
  const deadline = AbortSignal.timeout(5_000);
  let expire;
  const expired = new Promise((_resolve, reject) => {
    expire = () => reject(new Error('The canonical request did not close on Stop'));
    deadline.addEventListener('abort', expire, { once: true });
  });
  try {
    await Promise.race([Promise.all([f.execution().stop(), disconnected.promise]), expired]);
  } finally {
    deadline.removeEventListener('abort', expire);
    f.controls.beforeRead = null; release.resolve();
  }
  expect(await running).toMatchObject({ ok: false });
  await f.restart();
  expect(await f.owner.inbox.pending(f.bot.id)).toEqual({ requests: [] });
  expect(f.ordinaryCalls()).toBe(0);
  expect(f.hints).toEqual([]);
});

it.each([true, false])('retains the exact ready address across a configured Chats change for legacy receipt = %s', async (legacy) => {
  const f = await createMainCallbackFixture({ configuredChats: !legacy });
  if (legacy) {
    const { directory: _directory, ...saved } = JSON.parse(await fs.readFile(receiptFile(f), 'utf8'));
    await fs.writeFile(receiptFile(f), JSON.stringify(saved));
  }
  f.deps.chatsDir = path.join(f.root, 'changed-chats');
  await f.restart();
  expect(await f.owner.ensure(f.bot.id)).toEqual(f.main);
  const running = f.invoke(f.main.sessionId, f.parameters); await f.waitForMain(running);
  const entry = (await f.owner.inbox.pending(f.bot.id)).requests[0];
  await f.owner.inbox.settle(f.bot.id, { ...entry, reply: { ok: true, result: f.result } });
  expect(await running).toMatchObject({ ok: true, data: f.result });
  expect(f.created).toHaveLength(1);
});

it('requires managed callback authentication and provides no private HTTP submission operation', async () => {
  const f = await createMainCallbackFixture();
  const response = await fetch(`${f.callback.origin}/api/openchamber/agent-tool`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionID: f.main.sessionId, callID: 'call_context',
      input: { action: 'session.create', ...f.parameters } }),
  });
  expect(response.status).toBe(401);
  expect(await f.send('main-create-request', { ...f.request, parameters: f.parameters })).toMatchObject({ status: 400 });
  expect(await f.owner.inbox.pending(f.bot.id)).toEqual({ requests: [] });
  expect(f.ordinaryCalls()).toBe(0);
  expect(f.hints).toEqual([]);
});
