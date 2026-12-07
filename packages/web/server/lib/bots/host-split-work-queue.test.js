import fs from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { readGoalAttempts } from './work-goal-audit-host.test-support.js';
import { cleanups } from '../agent-server/bot-service-main.test-support.js';
import { assistantRecord } from '../session-goal/runtime.fixture.js';
const projectedGoal = (event) => event.payload.data?.metadata?.openchamber?.goal;
import { deliver, open, settled } from './host-split-work-queue.test-support.js';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

it('delivers a split composer goal through the real host and publishes its admitted metadata on the ordered hub', async () => {
  const f = await open();
  const accepted = [];
  f.events.subscribeEvent((event) => accepted.push(event), { spaces: true });
  const projectedUpdate = f.next('native', (event) =>
    event.payload.type === 'session.metadata.updated' && event.payload.data?.sessionID === f.sessionId);
  const admitted = await f.enqueue();
  expect(admitted.status).toBe(200);
  const { itemId } = await admitted.json();
  expect(await (await f.queue()).json()).toMatchObject({
    queueOwner: 'bot-work', spaceId: f.space.id, session: { items: [{ id: itemId }] },
  });
  const sent = f.next('queue', settled);
  await f.idle();
  await sent;
  await projectedUpdate;
  expect(f.messages.get(f.sessionId).map(({ text }) => text)).toEqual(['Explain the calculator.', 'Verify calculator addition.']);
  expect(await readGoalAttempts(f.dataDir, f.sessionId)).toMatchObject([{
    state: 'settled', attempt: { operationId: `queue:${itemId}` }, outcome: { kind: 'submitted' },
  }]);
  const response = await f.readGoal();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ data: {
    openchamberGoalProjection: 'projected', metadata: { openchamber: { goal: { status: 'active' } } },
  } });
  const projected = accepted.filter(({ payload }) => payload.type === 'session.metadata.updated');
  expect(projected.map(({ spaceId, directory, payload }) => ({ spaceId, directory, data: payload.data }))).toEqual([{
    spaceId: f.space.id, directory: f.space.directory,
    data: expect.objectContaining({ sessionID: f.sessionId, openchamberGoalProjection: 'projected',
      metadata: expect.objectContaining({ openchamber: expect.objectContaining({ goal: expect.objectContaining({ status: 'active' }) }) }) }),
  }]);
}, 15_000);

it('retains a queued split item when its current project grant is withdrawn before delivery', async () => {
  const f = await open();
  const admitted = await f.enqueue();
  expect(admitted.status).toBe(200);
  const { itemId } = await admitted.json();
  await f.updateBot((bot) => ({ ...bot, projects: {} }));
  await f.idle();
  await f.host.reconnectMain({ origin: 'agent', spaceId: null });
  expect(f.messages.get(f.sessionId)).toHaveLength(1);
  expect(await (await f.queue()).json()).toMatchObject({ session: { items: [{ id: itemId }] } });
  const native = await (await f.readGoal()).json();
  expect(native.data.metadata?.openchamber?.goal).toBeUndefined();
  expect((await f.queue(`/items/${itemId}`, { method: 'DELETE' })).status).toBe(200);
  await f.host.stop();
  expect(f.messages.get(f.sessionId)).toHaveLength(1);
});

it.each(['startup', 'agent reconnect'])('recovers the delivered split generation on %s without replaying its prompt', async (source) => {
  const f = await open();
  await deliver(f);
  const before = await (await f.readGoal()).json();
  await f.host.stop();
  if (source === 'agent reconnect') await f.updateBot((bot) => ({ ...bot, projects: {} }));
  const host = f.h.buildHost();
  cleanups.push(() => host.stop());
  f.messages.set(f.sessionId, [assistantRecord({
    sessionID: f.sessionId, model: { providerID: 'catalog', id: 'chosen' },
    content: [{ type: 'text', text: 'Calculator addition is verified.' }],
    tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: Date.now() + 1, completed: Date.now() + 2 },
  })]);
  delete f.state.active[f.sessionId];
  const complete = f.next('native', (event) => projectedGoal(event)?.status === 'complete');

  expect(await host.start()).toEqual({ failures: [] });
  if (source === 'agent reconnect') {
    expect(f.warnings).toContainEqual(['[bots] native goal recovery unavailable', {
      sessionId: f.sessionId, projectId: f.project.id, spaceId: f.space.id, code: 'BOT_PROJECT_ACCESS_REQUIRED',
    }]);
    await f.updateBot((bot) => ({ ...bot, projects: { [f.project.id]: 'read' } }));
    await host.reconnectMain({ origin: 'agent', spaceId: null });
  }
  await vi.advanceTimersByTimeAsync(3_000);
  const event = await complete;

  expect(projectedGoal(event)).toMatchObject({ id: before.data.metadata.openchamber.goal.id, status: 'complete' });
  expect((await readGoalAttempts(f.dataDir, f.sessionId)).filter(({ attempt }) => attempt.kind === 'queued')).toHaveLength(1);
});

it('drains split goal recovery before host shutdown releases the captured transport', async () => {
  const f = await open();
  await deliver(f);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const read = fs.readFile;
  let holding = true;
  vi.spyOn(fs, 'readFile').mockImplementation(async (file, ...args) => {
    const value = await read(file, ...args);
    if (holding && String(file).includes('/bots/work-goal-lifecycle/')) {
      holding = false; entered.resolve(); await release.promise;
    }
    return value;
  });
  const recovering = f.host.reconnectMain({ origin: 'agent', spaceId: null });
  await entered.promise;
  let drained = false;
  const stopping = f.host.stop().then(() => { drained = true; });
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(drained).toBe(false);
  } finally { release.resolve(); }
  await recovering;
  await stopping;
  const before = f.state.requests.length;
  f.state.available = false;
  await f.idle();
  expect(f.state.requests).toHaveLength(before);
});

it.each([{ withHub: false }, { splitMain: false }])('keeps private queues absent with %j', async (options) => {
  const f = await open(options);
  expect(f.host.workGoalProjection).toBeNull();
  if (f.enqueue) expect((await f.enqueue()).status).toBe(501);
});
