import { afterEach, expect, it, vi } from 'vitest';
import { cleanups } from '../agent-server/bot-service-main.test-support.js';
import { createAuxiliary, complete, resultAttempts, waitEntry, waitResult, localFallback, open, waitPending, request } from './split-work-auxiliary.test-support.js';

afterEach(() => vi.useRealTimers());
const ended = (f) => ({ type: 'session.status', properties: {
  sessionID: f.auxiliary.sessionId, status: { type: 'idle' },
} });

it('follows later auxiliary turns from the private ownWork binding and stops when the auxiliary is archived', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const f = await createAuxiliary();
  // Native metadata can be absent after a reload. It does not own this association.
  delete f.state.sessions.get(f.auxiliary.sessionId).metadata.openchamber.parentID;
  for (const index of [1, 2]) {
    const cursor = waitEntry(f, f.auxiliary.sessionId, (entry) =>
      entry === undefined || entry.afterIdleId === `idle_${index}` && !entry.messageId);
    complete(f, f.auxiliary.sessionId, index);
    await f.results.processPayload(ended(f), f.space.id);
    await vi.advanceTimersByTimeAsync(500);
    expect(await cursor).toMatchObject({ follow: true, parentSessionId: f.root.sessionId });
  }
  expect([...f.state.synthetics.values()].map(({ sessionId, text }) => [sessionId, text]))
    .toEqual([1, 2].map((index) => [f.root.sessionId, expect.stringContaining(`Calculator result ${index}.`)]));
  const removed = waitEntry(f, f.auxiliary.sessionId, (entry) => entry === undefined);
  f.state.sessions.get(f.auxiliary.sessionId).time.archived = 10;
  complete(f, f.auxiliary.sessionId, 3);
  await f.results.processPayload(ended(f), f.space.id);
  await vi.advanceTimersByTimeAsync(500);
  await removed;
  await f.results.stop();
  expect(resultAttempts(f)).toHaveLength(2);
  expect(f.syntheticAttempts).toEqual([]);
});

it('replays a lost work-root delivery after reconstruction with its original stable ID and no duplicate message', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const f = await createAuxiliary();
  const attempted = waitResult(f);
  f.state.fault = 'delivery';
  complete(f, f.auxiliary.sessionId);
  await f.results.processPayload(ended(f), f.space.id);
  await vi.advanceTimersByTimeAsync(500);
  await attempted;
  await f.host.stop();
  const pending = f.results.pending().find(({ sessionId }) => sessionId === f.auxiliary.sessionId);
  expect(pending).toMatchObject({ follow: true, targetIdleId: 'idle_1', messageId: expect.stringMatching(/^msg_/) });
  expect(f.state.synthetics.size).toBe(1);
  f.state.fault = null;
  const restored = f.h.buildHost();
  cleanups.push(() => restored.stop());
  await restored.start();
  await restored.splitMain.drain();
  const cursor = waitEntry(f, f.auxiliary.sessionId, (entry) => entry?.afterIdleId === 'idle_1' && !entry.messageId);

  await restored.recoverWorkDelegations(f.space.id, localFallback);
  await restored.reconnectMain({ origin: 'agent', spaceId: null });
  await vi.advanceTimersByTimeAsync(500);
  await cursor;
  await f.results.stop();

  expect(resultAttempts(f).map(({ body }) => body.id)).toEqual([pending.messageId, pending.messageId]);
  expect(f.state.synthetics.size).toBe(1);
  expect(f.state.prompts).toHaveLength(2);
  expect(f.syntheticAttempts).toEqual([]);
});

it('records an auxiliary result in an archived work root without waking it or refreshing an inference profile', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const f = await createAuxiliary();
  f.state.sessions.get(f.root.sessionId).time.archived = 10;
  const before = f.state.requests.length;
  const cursor = waitEntry(f, f.auxiliary.sessionId, (entry) => entry?.afterIdleId === 'idle_1' && !entry.messageId);
  complete(f, f.auxiliary.sessionId);

  await f.results.processPayload(ended(f), f.space.id);
  await vi.advanceTimersByTimeAsync(500);
  await cursor;
  await f.results.stop();

  expect([...f.state.synthetics.values()]).toEqual([expect.objectContaining({ sessionId: f.root.sessionId, resume: false })]);
  expect(f.state.requests.slice(before).filter(({ method }) => method === 'PATCH')).toEqual([]);
  expect(f.syntheticAttempts).toEqual([]);
});

it('records into an archived correction root while its ordinary checkout-backed dispatch stays unavailable', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const f = await open();
  const execute = f.controls.reply;
  f.controls.reply = (operation, input) => {
    if (operation === 'native-checkout-create' || operation === 'native-checkout-resolve') return {
      directory: `${f.project.path}-calculator-checkout`,
      source: { kind: 'native-bot-checkout', projectDirectory: f.project.path,
        projectId: input.projectId, botId: input.owner.botId, sessionId: input.owner.sessionId },
    };
    return execute(operation, input);
  };
  await f.updateBot((bot) => ({ ...bot, projects: { [f.project.id]: 'pr' } }));
  const { outcome: work } = await f.start({ prompt: 'Explain calculator multiplication.', title: 'Calculator correction' });
  await f.host.splitMain.recover();
  await f.host.splitMain.drain();
  f.root = (await work).value;
  expect(f.root.resultDelivery.status).toBe('pending');
  const { outcome } = await waitPending(f, request(f));
  await f.host.pullWorkDelegation(f.space.id, f.root.sessionId, localFallback);
  f.auxiliary = (await outcome).value;
  expect(f.auxiliary.resultDelivery.status).toBe('pending');
  f.state.sessions.get(f.root.sessionId).time.archived = 10;
  complete(f, f.auxiliary.sessionId);

  await expect(f.host.resolveDispatchBackend(f.root.sessionId)).rejects.toMatchObject({ code: 'BOT_WORK_SPACE_SCOPE_MISMATCH' });
  await f.results.processPayload(ended(f), f.space.id);
  await vi.advanceTimersByTimeAsync(500);
  await f.results.stop();

  expect([...f.state.synthetics.values()]).toEqual([expect.objectContaining({
    sessionId: f.root.sessionId, resume: false, text: expect.stringContaining('Calculator result 1.'),
  })]);
  expect(f.syntheticAttempts).toEqual([]);
});

it.each(['project', 'provider', 'archive'])('retains a delivery when current %s authority changes during its profile refresh', async (change) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const f = await createAuxiliary();
  const changed = Promise.withResolvers();
  f.state.afterRequest = async (route) => {
    if (route !== `PATCH /api/session/${f.root.sessionId}`) return;
    switch (change) {
      case 'project': await f.updateBot((bot) => ({ ...bot, projects: {} })); break;
      case 'provider': await f.updateBot((bot) => ({ ...bot, space: { ...bot.space, grants: [] } })); break;
      case 'archive': f.state.sessions.get(f.root.sessionId).time.archived = 10; break;
      default: throw new Error(`Unknown ordinary access change ${change}`);
    }
    changed.resolve();
  };
  complete(f, f.auxiliary.sessionId);

  await f.results.processPayload(ended(f), f.space.id);
  await vi.advanceTimersByTimeAsync(500);
  await changed.promise;
  await f.results.stop();

  expect(resultAttempts(f)).toEqual([]);
  expect(f.results.pending()).toContainEqual(expect.objectContaining({
    sessionId: f.auxiliary.sessionId, parentSessionId: f.root.sessionId,
    messageId: expect.stringMatching(/^msg_/), targetIdleId: 'idle_1',
  }));
});

it('retains an auxiliary result when its native directory no longer matches the recorded address', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const f = await createAuxiliary();
  f.state.sessions.get(f.auxiliary.sessionId).location.directory = `${f.space.directory}/another-folder`;
  complete(f, f.auxiliary.sessionId);

  await f.results.processPayload(ended(f), f.space.id);
  await vi.advanceTimersByTimeAsync(500);
  await f.results.stop();

  expect(resultAttempts(f)).toEqual([]);
  expect(f.results.pending()).toContainEqual(expect.objectContaining({
    sessionId: f.auxiliary.sessionId, parentSessionId: f.root.sessionId,
  }));
});

it('withholds a result archived during profile refresh and drops its follower on reconnect', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const f = await createAuxiliary();
  const archived = Promise.withResolvers();
  f.state.afterRequest = async (route) => {
    if (route === `PATCH /api/session/${f.root.sessionId}`) {
      f.state.sessions.get(f.auxiliary.sessionId).time.archived = 10;
      archived.resolve();
    }
  };
  complete(f, f.auxiliary.sessionId);
  await f.results.processPayload(ended(f), f.space.id);
  await vi.advanceTimersByTimeAsync(500);
  await archived.promise;
  await f.results.stop();
  expect(resultAttempts(f)).toEqual([]);
  expect(f.results.pending()).toContainEqual(expect.objectContaining({
    sessionId: f.auxiliary.sessionId, messageId: expect.stringMatching(/^msg_/),
  }));
  await f.host.stop();
  f.state.afterRequest = async () => {};
  const restored = f.h.buildHost();
  cleanups.push(() => restored.stop());

  await restored.start();
  await restored.splitMain.drain();
  await vi.advanceTimersByTimeAsync(500);
  await f.results.stop();

  expect(f.results.pending().filter(({ sessionId }) => sessionId === f.auxiliary.sessionId)).toEqual([]);
  expect(resultAttempts(f)).toEqual([]);
});

it('reports not-scheduled when a confirmed auxiliary prompt has lost its native work-root receiver', async () => {
  const f = await open();
  const { outcome } = await waitPending(f, request(f));
  f.state.afterRequest = async (route) => {
    if (route.endsWith('/prompt')) f.state.sessions.delete(f.root.sessionId);
  };

  await f.host.pullWorkDelegation(f.space.id, f.root.sessionId, localFallback);

  expect(await outcome).toMatchObject({ value: { promptDispatched: true, resultDelivery: { status: 'not-scheduled' } } });
  expect(f.results.pending()).toEqual([expect.objectContaining({ sessionId: f.root.sessionId, parentSessionId: f.main.sessionId })]);
  expect(resultAttempts(f)).toEqual([]);
});
