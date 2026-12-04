import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { hostWorkQueueFixture } from './host-work-queue.test-support.js';
import { readGoalAttempts } from './work-goal-audit-host.test-support.js';
import { botInputDigest } from './effect-owner.js';

const idleQueue = (event) => event.type === 'openchamber:message-queue.updated'
  && event.properties.session.sendingId === null;
const delivered = (event) => idleQueue(event) && event.properties.session.items.length === 0;
const completeAnswer = '{"all_done":true,"remaining":false,"needs_user":false}';
const send = async (f, text, { sessionId = f.sessionId, goal = { tokenBudget: null } } = {}) => {
  const admitted = await f.request('/items', 'POST', f.input(text, goal), { sessionId });
  expect(admitted.status).toBe(200);
  const settled = f.next('broadcast', (event) => idleQueue(event) && event.properties.session.sessionId === sessionId);
  await f.idle(sessionId);
  await settled;
  return admitted;
};

it('delivers an authenticated busy composer goal through the constructed local host and retains its native receipt', async () => {
  const f = await hostWorkQueueFixture();
  const text = 'Finish the calculator and verify addition with zero.';
  const admitted = await f.request('/items', 'POST', f.input(text));
  expect(admitted.status).toBe(200);
  expect((await f.request()).body).toMatchObject({ queueOwner: 'bot-work', spaceId: f.state.spaces[0].id,
    session: { items: [{ id: admitted.body.itemId }] } });
  expect((await f.request('/items', 'POST', f.input(text), { token: false })).status).toBe(401);
  expect(f.state.prompts).toEqual([]);
  const sent = f.next('broadcast', idleQueue);

  await f.idle();
  await sent;

  expect(f.state.prompts.map((prompt) => prompt.text)).toEqual([text]);
  expect(await readGoalAttempts(f.dataDir, f.sessionId)).toMatchObject([{
    state: 'settled', attempt: { kind: 'queued', operationId: `queue:${admitted.body.itemId}` },
    outcome: { kind: 'submitted', receipt: { id: f.state.prompts[0].id } },
  }]);
  const before = await f.owner.read(f.sessionId);
  expect(before.change).toMatchObject({ queueOperationId: `queue:${admitted.body.itemId}`, registration: { generation: 1 } });
});

it('restores the delivered goal generation on host startup without replaying its queued prompt', async () => {
  const f = await hostWorkQueueFixture();
  await send(f, 'Verify calculator addition with zero.');
  const before = await f.owner.read(f.sessionId);
  f.completed();
  f.state.answer = completeAnswer;
  const complete = f.next('goal', (record) => record.target.sessionId === f.sessionId && record.runtime?.goal.status === 'complete');

  expect(await f.reopen()).toEqual({ failures: [] });
  await vi.advanceTimersByTimeAsync(3_000);
  await complete;

  const after = await f.owner.read(f.sessionId);
  expect(after.change.registration).toEqual(before.change.registration);
  expect(after.goal).toMatchObject({ id: before.goal.id, status: 'complete' });
  expect(f.state.prompts).toHaveLength(1);
  expect(f.state.generations).toHaveLength(1);
});

it('does not wake an unsent prepared goal after its item is removed and the host restarts', async () => {
  const f = await hostWorkQueueFixture();
  f.faults.synthetic = true;
  const pending = await send(f, 'Verify calculator subtraction.');
  expect((await f.owner.read(f.sessionId)).change.phase).toBe('applied');
  expect(f.state.prompts).toEqual([]);
  expect((await f.request(`/items/${pending.body.itemId}`, 'DELETE')).body.session.items).toEqual([]);
  f.faults.synthetic = false;
  f.completed();
  f.state.answer = completeAnswer;

  await f.reopen();
  await vi.advanceTimersByTimeAsync(3_000);

  expect(f.state.generations).toEqual([]);
  expect(f.state.prompts).toEqual([]);
  expect((await f.owner.read(f.sessionId)).goal.status).toBe('active');
});

it('reports a revoked session during healthy startup and restores only its captured Space on reconnect', async () => {
  const f = await hostWorkQueueFixture();
  await send(f, 'Verify calculator addition with zero.');
  const before = await f.owner.read(f.sessionId);
  f.state.spaceGranted = false;

  expect(await f.reopen()).toEqual({ failures: [] });
  expect(f.warnings).toContainEqual(['[bots] native goal recovery unavailable', {
    sessionId: f.sessionId, projectId: 'project', spaceId: f.state.spaces[0].id, code: 'BOT_WORK_PLACEMENT_UNAVAILABLE',
  }]);
  f.host.reconnect('111111111111');
  await vi.advanceTimersByTimeAsync(3_000);
  expect(f.state.generations).toEqual([]);
  f.state.spaceGranted = true;
  f.completed();
  f.state.answer = completeAnswer;
  const mounted = f.next('goal-kickoff', () => true);
  const complete = f.next('goal', (record) => record.target.sessionId === f.sessionId && record.runtime?.goal.status === 'complete');

  f.host.reconnect(f.state.spaces[0].id);
  await mounted;
  await vi.advanceTimersByTimeAsync(3_000);
  await complete;

  expect((await f.owner.read(f.sessionId)).change.registration).toEqual(before.change.registration);
  expect(f.state.prompts).toHaveLength(1);
  expect(f.state.generations).toHaveLength(1);
});

it('rechecks Bot project permission at delayed queue dispatch and keeps management available', async () => {
  const f = await hostWorkQueueFixture();
  const admitted = await f.request('/items', 'POST', f.input('Verify calculator addition.'));
  const bot = f.state.bot;
  await f.saveBot({ ...bot, projects: {} });
  const refused = f.next('broadcast', idleQueue);

  await f.idle();
  await refused;

  expect(f.state.prompts).toEqual([]);
  expect(f.state.generations).toEqual([]);
  expect((await f.request()).body.session.items[0].id).toBe(admitted.body.itemId);
  expect((await f.request(`/items/${admitted.body.itemId}/take`, 'POST')).body.item.text).toBe('Verify calculator addition.');
});

it('preserves non-goal composer delivery and ordinary child queue ownership', async () => {
  const f = await hostWorkQueueFixture();
  const ordinary = await f.child.enqueue('ses_ordinary', f.directory, f.input('Ordinary calculator work.', null).item);

  await send(f, 'Calculator context.', { goal: null });

  expect(f.state.prompts.map((prompt) => prompt.text)).toEqual(['Calculator context.']);
  expect((await f.owner.read(f.sessionId)).change).toBeNull();
  const snapshot = await f.request('snapshot');
  expect(snapshot.body.sessions[0].items[0].id).toBe(ordinary.itemId);
  expect(snapshot.body.work.sessions).toEqual([]);
  const pending = await f.child.enqueue(f.sessionId, f.directory, f.input('Existing child work.', null).item);
  expect((await f.request('snapshot')).body.code).toBe('BOT_WORK_QUEUE_CHILD_OWNED');
  expect(f.child.sessionSnapshot(f.sessionId).items[0].id).toBe(pending.itemId);
});

it('leaves the native opt-in closed without its hub and preserves ordinary host routing', async () => {
  const f = await hostWorkQueueFixture({ withHub: false });

  const owned = await f.request('/items', 'POST', f.input('Verify calculator addition.'));
  const ordinary = await f.request('', 'GET', undefined, { sessionId: 'ses_ordinary' });
  await vi.advanceTimersByTimeAsync(3_000);

  expect(owned).toMatchObject({ status: 501, body: { code: 'BOT_WORK_PLACEMENT_UNAVAILABLE' } });
  expect(ordinary).toEqual({ status: 418, body: { ordinary: true } });
  expect(f.state.prompts).toEqual([]);
  expect(f.state.generations).toEqual([]);
});

it('recovers a recorded auxiliary independently when its root is archived', async () => {
  const f = await hostWorkQueueFixture();
  const auxiliary = await f.auxiliary();
  await send(f, 'Verify calculator addition.');
  await send(f, 'Verify calculator subtraction.', { sessionId: auxiliary });
  const before = await f.owner.read(auxiliary);
  f.state.sessions.get(f.sessionId).time.archived = 1;
  f.completed(auxiliary);
  f.state.answer = completeAnswer;
  const complete = f.next('goal', (record) => record.target.sessionId === auxiliary && record.runtime?.goal.status === 'complete');

  expect(await f.reopen()).toEqual({ failures: [] });
  await vi.advanceTimersByTimeAsync(3_000);
  await complete;

  expect((await f.owner.read(auxiliary)).change.registration).toEqual(before.change.registration);
  expect(f.warnings).toContainEqual(['[bots] native goal recovery unavailable', {
    sessionId: f.sessionId, projectId: 'project', spaceId: f.state.spaces[0].id, code: 'BOT_WORK_ARCHIVED',
  }]);
  expect(f.state.prompts).toHaveLength(2);
  expect(f.state.generations).toHaveLength(1);
});

it.each(['event', 'reconnect'])('drains an admitted goal %s read before the Space transport can close', async (source) => {
  const f = await hostWorkQueueFixture();
  await send(f, 'Verify calculator addition.');
  const before = await f.owner.read(f.sessionId);
  if (source === 'reconnect') {
    f.state.spaceGranted = false;
    await f.reopen();
    f.state.spaceGranted = true;
  }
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
  if (source === 'event') {
    f.emit(f.sessionId, { payload: {
      id: 'busy-after-prompt', type: 'session.execution.started', created: Date.now(),
      data: { sessionID: f.sessionId }, durable: { aggregateID: f.sessionId, seq: 2 },
    } });
  } else f.host.reconnect(f.state.spaces[0].id);
  await entered.promise;
  let drained = false;
  const stopped = f.host.stop().then(() => { drained = true; });

  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(drained).toBe(false);
  } finally { release.resolve(); }
  await stopped;
  const requests = f.state.requests.length;
  f.state.beforePlacementCheck = async () => { throw new Error('The controlled Space transport is closed'); };
  f.emit();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(f.state.requests).toHaveLength(requests);
  const file = path.join(f.dataDir, 'bots/work-goal-lifecycle', `${botInputDigest({ sessionId: f.sessionId })}.json`);
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  expect(saved.runtime?.goal ?? saved.changes.at(-1).goal).toEqual(before.goal);
});
