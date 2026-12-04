import { afterEach, expect, it, vi } from 'vitest';
import { fixture } from './host-split.test-support.js';
import { cleanups } from '../agent-server/bot-service-main.test-support.js';
import { createAgentStreams } from '../agent-server/agent-streams.js';

const agent = { origin: 'agent', spaceId: null };
afterEach(() => vi.useRealTimers());

it('recovers a captured main once at host startup and exposes the same main through public routes', async () => {
  const f = await fixture();
  const { outcome } = await f.start();

  const starting = f.host.start();
  expect(f.host.start()).toBe(starting);
  await starting;
  await f.host.splitMain.drain();

  expect(f.state.prompts).toHaveLength(1);
  expect(f.inboxPages()).toBe(2);
  expect(await outcome).toMatchObject({ value: { promptDispatched: true } });
  expect(await f.h.requestApi(`/bots/${f.bot.id}/chats`)).toMatchObject({
    status: 200, body: { main: f.main, available: { mainChat: true, takeOver: false } },
  });
  expect(await f.h.requestApi(`/bots/${f.bot.id}/main`, 'POST')).toMatchObject({
    status: 200, body: { session: f.main },
  });
});

it('recovers pending main creation on the agent control reconnect only', async () => {
  const f = await fixture();
  await f.host.start();
  await f.host.splitMain.drain();
  const pages = f.inboxPages();
  const { outcome } = await f.start();

  f.host.reconnect();
  await f.host.reconnectMain({ origin: 'space', spaceId: f.space.id });
  await f.host.splitMain.drain();
  expect(f.inboxPages()).toBe(pages);
  await f.host.reconnectMain(agent);
  await f.host.splitMain.drain();

  expect(f.state.prompts).toHaveLength(1);
  expect(f.inboxPages() - pages).toBe(2);
  expect(await outcome).toMatchObject({ value: { promptDispatched: true } });
});

it('uses one authenticated control metadata hint to wake the captured main without trusting payload provenance', async () => {
  const f = await fixture();
  await f.host.start();
  await f.host.splitMain.drain();
  const { outcome } = await f.start();
  const connected = Promise.withResolvers();
  let control;
  const sockets = new Set();
  for (const route of ['/api/openchamber/events', '/api/notifications/stream']) {
    f.agentApp.get(route, (req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.flushHeaders();
      sockets.add(res);
      req.once('close', () => sockets.delete(res));
      if (route === '/api/openchamber/events') { control = res; connected.resolve(); }
    });
  }
  cleanups.push(() => { for (const socket of sockets) socket.end(); });
  const awakened = Promise.withResolvers();
  const streams = createAgentStreams({
    upstream: f.upstream, isSpaceSession: (id) => f.state.sessions.has(id),
    broadcastUiEvent: () => {}, broadcastGlobalUiEvent: () => {},
    onBotMainCreatePending: (sessionId) => {
      void f.host.wakeMain(sessionId, agent).then(() => awakened.resolve());
    },
  });
  cleanups.push(() => streams.close());
  streams.start();
  await connected.promise;
  const pages = f.inboxPages();

  control.write(`data: ${JSON.stringify({
    type: 'openchamber:session-metadata', origin: 'space', spaceId: f.space.id,
    properties: { sessionID: f.main.sessionId, metadata: { openchamber: { botMainCreatePending: 'a'.repeat(64) } } },
  })}\n\n`);
  await awakened.promise;
  await f.host.splitMain.drain();

  expect(f.inboxPages() - pages).toBe(2);
  expect(f.state.prompts).toHaveLength(1);
  expect(await outcome).toMatchObject({ value: { promptDispatched: true } });
});

it('rejects wrong subscription scopes and unknown main hints without creating work', async () => {
  const f = await fixture();
  await f.host.start();
  await f.host.splitMain.drain();
  const pages = f.inboxPages();

  await f.host.wakeMain(f.main.sessionId, { origin: 'space', spaceId: f.space.id });
  await f.host.wakeMain(f.main.sessionId, { origin: 'agent', spaceId: f.space.id });
  await f.host.wakeMain('ses_unrelated', agent);
  f.state.sessions.set(f.main.sessionId, {});
  await f.host.wakeMain(f.main.sessionId, agent);
  await f.host.splitMain.drain();

  expect(f.inboxPages()).toBe(pages);
  expect(f.created).toHaveLength(1);
  expect(f.state.prompts).toEqual([]);
});

it('refuses creation through an unavailable Space owner without local execution or result registration', async () => {
  const f = await fixture();
  f.state.available = false;
  const { outcome } = await f.start();

  await f.host.start();
  await f.host.splitMain.drain();

  expect(await outcome).toMatchObject({ error: { code: 'BOT_WORK_PLACEMENT_UNAVAILABLE' } });
  expect(f.state.allocations).toEqual([]);
  expect(f.state.prompts).toEqual([]);
  expect(f.h.records.size).toBe(0);
  expect(f.results.pending()).toEqual([]);
});

it('ignores payload Space labels and an agent subscription when collecting a placed result', async () => {
  const f = await fixture();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { outcome } = await f.start();
  await f.host.start();
  await f.host.splitMain.drain();
  const { value } = await outcome;
  f.state.active = {};
  f.state.messages = [
    { id: 'idle_done', type: 'idle', outcome: 'succeeded', time: { created: 2 } },
    { id: 'msg_answer', type: 'assistant', content: [{ type: 'text', text: 'Scoped result.' }], time: { created: 1 } },
  ];
  const delivered = Promise.withResolvers();
  f.controls.afterExecution = async (operation) => { if (operation === 'main-result-deliver') delivered.resolve(); };
  await f.host.processSplitPayload({
    type: 'session.status', properties: { sessionID: value.sessionId, status: { type: 'idle' } },
  }, { origin: 'space', spaceId: f.space.id });

  await f.host.processSplitPayload({
    type: 'session.status', origin: 'space', spaceId: f.space.id,
    properties: { sessionID: value.sessionId, status: { type: 'busy' } },
  }, { origin: 'agent', spaceId: f.space.id });
  await vi.advanceTimersByTimeAsync(500);
  await delivered.promise;
  await f.results.stop();

  expect([...f.synthetic.values()]).toMatchObject([{
    text: expect.stringContaining('Scoped result.'), metadata: { sessionID: value.sessionId },
  }]);
  expect(f.results.pending()).toEqual([]);
});

it('drains an admitted inbox read and result read before closing Space and agent transports', async () => {
  const f = await fixture();
  const { outcome } = await f.start();
  await f.host.start();
  await f.host.splitMain.drain();
  const { value } = await outcome;
  const resultEntered = Promise.withResolvers();
  const resultReleased = Promise.withResolvers();
  const inboxEntered = Promise.withResolvers();
  const inboxReleased = Promise.withResolvers();
  f.state.afterRequest = async (route) => {
    if (route === 'GET /api/session/active') {
      resultEntered.resolve();
      await resultReleased.promise;
    }
  };
  f.controls.afterExecution = async (operation) => {
    if (operation === 'main-create-pending') { inboxEntered.resolve(); await inboxReleased.promise; }
  };
  await f.host.processSplitPayload({
    type: 'session.status', properties: { sessionID: value.sessionId, status: { type: 'idle' } },
  }, { origin: 'space', spaceId: f.space.id });
  await resultEntered.promise;
  await f.host.reconnectMain(agent);
  await inboxEntered.promise;
  let closed = false;

  const shutdown = f.host.stop().then(() => { f.upstream.close(); f.state.available = false; closed = true; });
  try {
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).toBe(false);
    inboxReleased.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).toBe(false);
  } finally {
    inboxReleased.resolve();
    resultReleased.resolve();
    await shutdown;
  }

  expect(f.results.pending()).toMatchObject([{ sessionId: value.sessionId, parentSessionId: f.main.sessionId }]);
  expect(f.syntheticAttempts).toEqual([]);
  await expect(f.host.splitMain.mainFor(f.main.sessionId)).rejects.toMatchObject({ name: 'AbortError' });
});
