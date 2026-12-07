import fs from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { queueGoalFixture } from './work-queue-goals.test-support.js';
import { failWrite, deferred } from './work-goal-lifecycle.test-support.js';
import { mutationModule } from './native-work-correction.test-support.js';
import { createBotWorkGoalQueues } from './work-queue-goals.js';

const remaining = '{"all_done":false,"remaining":true,"needs_user":false}';
const realSetTimeout = setTimeout;

it('prepares a busy queued calculator goal through the real captured lifecycle, then audits its completed turn', async () => {
  const f = await queueGoalFixture();
  const text = 'Finish the calculator and verify addition with zero. '.repeat(150);
  const queued = await f.enqueue(text);
  await f.flush();
  expect(f.state.generations).toEqual([]);
  expect(f.state.prompts).toEqual([]);
  f.state.sessions.get(f.sessionId).model = { providerID: 'granted', id: 'later-selection' };

  await f.idle();

  const active = await f.composition.goals.read(f.sessionId);
  expect(active.change).toMatchObject({ changeId: `queue:${queued.itemId}`, phase: 'applied',
    registration: { generation: 1 }, preparation: { objective: text.trim(), modelID: 'flash' } });
  expect(f.state.generations).toHaveLength(1);
  expect(f.state.generations[0]).toMatchObject({ model: { id: 'flash', providerID: 'granted' } });
  expect(f.state.prompts.map((prompt) => prompt.text)).toEqual([text]);
  expect(f.synthetics.size).toBe(1);
  expect((await f.queue()).snapshot().sessions).toEqual([]);
  expect(f.state.sessions.get(f.sessionId).metadata.openchamber.goal).toBeUndefined();
  expect(await f.composition.goals.readObjective(f.sessionId)).toBe('The calculator and its tests work.');
  f.state.answer = remaining;
  f.completed();
  f.emit();
  await f.flush();
  expect(f.state.prompts).toHaveLength(2);
  expect((await f.composition.goals.readSessionMetadata(f.sessionId)).openchamber.goal.turnsUsed).toBe(1);
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

it('keeps failed activation queued and recovers its exact objective and generation after restart', async () => {
  const f = await queueGoalFixture();
  const queued = await f.enqueue('Finish the calculator. '.repeat(300));
  failWrite('work-goal-lifecycle', (record) => record.changes.at(-1).phase === 'applied');
  await f.idle();
  const pending = (await f.composition.goals.read(f.sessionId)).change;
  expect(pending.phase).toBe('preparing');
  expect(f.state.prompts).toEqual([]);
  expect(f.synthetics.size).toBe(0);
  expect((await (await f.queue()).sessionSnapshot(f.sessionId)).items[0].id).toBe(queued.itemId);
  vi.restoreAllMocks();

  await f.reopen();
  await f.flush();

  const active = (await f.composition.goals.read(f.sessionId)).change;
  expect(active.registration).toEqual(pending.registration);
  expect(active.goal.id).toBe(pending.goalId);
  expect(f.state.objectives.map(({ key }) => key)).toEqual([pending.objectiveKey, pending.objectiveKey]);
  expect(f.state.generations).toHaveLength(1);
  expect(f.state.prompts).toHaveLength(1);
});

async function keepsAppliedGoalDormant(create) {
  const f = await queueGoalFixture(create);
  const queued = await f.enqueue('Verify the calculator.');
  f.faults.synthetic = true;
  await f.idle();
  const active = (await f.composition.goals.read(f.sessionId)).change;
  expect(active.phase).toBe('applied');
  expect(active.changeId).toBe(`queue:${queued.itemId}`);
  f.completed();
  f.state.answer = remaining;

  await f.composition.recover(f.sessionId);
  f.emit();
  await f.flush();

  expect(f.state.generations).toEqual([]);
  expect(f.state.prompts).toEqual([]);
  expect((await (await f.queue()).sessionSnapshot(f.sessionId)).items[0].id).toBe(queued.itemId);
  f.faults.synthetic = false;
  await f.reopen();
  await f.flush();
  expect(f.state.prompts.map((prompt) => prompt.text)).toEqual(['Verify the calculator.']);
  expect((await f.composition.goals.read(f.sessionId)).change.registration).toEqual(active.registration);
}
it('keeps an applied goal dormant until its queued prompt has actually been sent', () => keepsAppliedGoalDormant());

it('retains an uncertain fitting attempt across queue retries without another inference or prompt', async () => {
  const f = await queueGoalFixture();
  const queued = await f.enqueue('Finish the calculator. '.repeat(300));
  failWrite('work-goal-lifecycle', (record) => record.changes.at(-1).generated !== null);
  await f.idle();
  expect(f.state.generations).toHaveLength(1);
  vi.restoreAllMocks();

  await f.reopen();
  await f.flush();

  expect(f.state.generations).toHaveLength(1);
  expect(f.state.prompts).toEqual([]);
  expect((await (await f.queue()).sessionSnapshot(f.sessionId)).items[0].id).toBe(queued.itemId);
  expect((await f.composition.goals.read(f.sessionId)).change).toMatchObject({ phase: 'preparing', generated: null });
});

it.each(['project', 'space', 'model'])('retains the goal without starting a prompt when %s admission is revoked', async (access) => {
  const f = await queueGoalFixture();
  const bot = f.state.bot;
  const queued = await f.enqueue('Finish the calculator. '.repeat(300));
  if (access === 'project') f.state.bot = { ...bot, projects: {} };
  if (access === 'space') f.state.spaceGranted = false;
  if (access === 'model') f.state.modelEnabled = false;

  await f.idle();

  expect(f.state.generations).toEqual([]);
  expect(f.state.prompts).toEqual([]);
  expect((await (await f.queue()).sessionSnapshot(f.sessionId)).items[0].id).toBe(queued.itemId);
  f.state.bot = bot;
  f.state.spaceGranted = true;
  f.state.modelEnabled = true;
  await f.reopen();
  await f.flush();
  expect(f.state.prompts).toHaveLength(1);
});

it('preserves the ordinary inline objective fallback for a captured storage failure', async () => {
  const f = await queueGoalFixture();
  await f.enqueue('Verify calculator addition with zero.');
  f.state.objectiveFailure = true;

  await f.idle();

  expect((await f.composition.goals.readSessionMetadata(f.sessionId)).openchamber.goal)
    .toMatchObject({ objective: 'Verify calculator addition with zero.', objectiveFile: false, status: 'active' });
  expect(f.state.prompts).toHaveLength(1);
});

it.each([401, 403])('keeps an objective access refusal with status %s pending without falling back to an inline goal', async (status) => {
  const f = await queueGoalFixture();
  const queued = await f.enqueue('Verify calculator addition with zero.');
  f.faults.objectiveStatus = status;

  await f.idle();

  expect(f.state.prompts).toEqual([]);
  expect((await f.composition.goals.read(f.sessionId)).change.phase).toBe('preparing');
  expect((await (await f.queue()).sessionSnapshot(f.sessionId)).items[0].id).toBe(queued.itemId);
});

it('recovers only the confirmed scoped goal after reconstruction and refuses revoked execution', async () => {
  const f = await queueGoalFixture();
  await f.enqueue('Verify the calculator.');
  await f.idle();
  const before = await f.composition.goals.readSessionMetadata(f.sessionId);
  await f.reopen();
  expect(await f.composition.goals.readSessionMetadata(f.sessionId)).toEqual(before);
  f.completed();
  f.state.answer = remaining;
  f.state.bot = { ...f.state.bot, projects: {} };

  await expect(f.composition.recover(f.sessionId)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  await f.flush();
  expect(f.state.prompts).toHaveLength(1);
  f.state.bot = { ...f.state.bot, projects: { project: 'read' } };
  await f.composition.recover(f.sessionId);
  await f.flush();
  expect(f.state.prompts).toHaveLength(2);
  const after = await f.composition.goals.readSessionMetadata(f.sessionId);
  await f.reopen();
  await f.composition.recover(f.sessionId);
  await f.flush();
  expect(f.state.prompts).toHaveLength(2);
  expect(await f.composition.goals.readSessionMetadata(f.sessionId)).toEqual(after);
});

async function pausesWhileAuditIsHeld(create = createBotWorkGoalQueues) {
  const f = await queueGoalFixture(create);
  await f.enqueue('Verify the calculator.');
  await f.idle();
  const active = await f.composition.goals.read(f.sessionId);
  const entered = deferred();
  const release = deferred();
  f.state.beforeGeneration = async () => { entered.resolve(); await release.promise; };
  f.completed();
  f.state.answer = remaining;
  f.emit();
  await vi.advanceTimersByTimeAsync(10);
  await entered.promise;
  const paused = f.composition.control(active.target, 'pause').then(
    (value) => ({ kind: 'response', value }), (error) => ({ kind: 'error', error }));
  const pauseDeadline = new Promise((resolve) => realSetTimeout(() => resolve({ kind: 'timeout' }), 2_000));
  let shutdown;
  let stopped = false;
  try {
    const pause = await Promise.race([paused, pauseDeadline]);
    expect(pause.kind).toBe('response');
    expect(pause.value.session.metadata.openchamber.goal)
      .toMatchObject({ id: active.goal.id, status: 'paused' });

    shutdown = f.composition.stop().then(() => { stopped = true; });
    const shutdownDeadline = new Promise((resolve) => realSetTimeout(() => resolve(false), 1_000));
    expect(await Promise.race([shutdown.then(() => true), shutdownDeadline])).toBe(false);
  } finally {
    release.resolve();
    f.state.beforeGeneration = async () => {};
    await paused;
    await shutdown;
  }
  expect(stopped).toBe(true);
}
it('pauses while an audit is held and drains the retired host on shutdown', () => pausesWhileAuditIsHeld());

async function drainsGoalEvents(create) {
  const f = await queueGoalFixture(create);
  await f.enqueue('Verify the calculator.');
  await f.idle();
  const before = await f.composition.goals.read(f.sessionId);
  const entered = deferred();
  const release = deferred();
  f.state.beforePlacementCheck = async () => { entered.resolve(); await release.promise; };
  f.emit('session.execution.started');
  await entered.promise;
  let stopped = false;
  const stop = f.composition.stop().then(() => { stopped = true; });
  try { await vi.advanceTimersByTimeAsync(0); expect(stopped).toBe(false); }
  finally { release.resolve(); await stop; }
  f.state.beforePlacementCheck = async () => {};
  await f.reopen();
  expect(await f.composition.goals.read(f.sessionId)).toEqual(before);
  expect(f.state.prompts).toHaveLength(1);
}
it('drains event reads on stop without losing the applied goal', () => drainsGoalEvents());

it('preserves native queue order for non-goal messages and leaves the ordinary Space queue untouched', async () => {
  const f = await queueGoalFixture();
  const ordinary = await f.ordinary.enqueue('ses_ordinary', f.directory, {
    content: 'Ordinary calculator work.', text: 'Ordinary calculator work.', context: [], attachments: [],
    sendConfig: { providerID: 'ordinary', modelID: 'independent' }, goal: { tokenBudget: null },
  });
  const first = await f.enqueue('Calculator context.', null);
  const second = await f.enqueue('Verify calculator addition.');
  await (await f.queue()).reorder(f.sessionId, [first.itemId, second.itemId]);

  await f.idle();
  expect((await f.composition.goals.read(f.sessionId)).change).toBeNull();
  expect(f.state.prompts.map((prompt) => prompt.text)).toEqual(['Calculator context.']);
  await f.idle();
  expect(f.state.prompts.map((prompt) => prompt.text)).toEqual(['Calculator context.', 'Verify calculator addition.']);
  expect((await f.composition.goals.read(f.sessionId)).change.changeId).toBe(`queue:${second.itemId}`);
  const space = await f.work.readQueueSpace(await f.work.captureQueue(f.sessionId));
  await expect(space.prepareGoalInCapturedSpace({})).rejects.toMatchObject({ code: 'BOT_WORK_GOAL_UNAVAILABLE' });
  expect(f.ordinary.sessionSnapshot('ses_ordinary').items).toMatchObject([{ id: ordinary.itemId, goal: { tokenBudget: null } }]);
});

const copies = [];
afterEach(async () => { await Promise.all(copies.splice(0).map((copy) => fs.rm(copy, { recursive: true, force: true }))); });
it.each([
  { name: 'confirmed queued delivery', from: '|| !await lifecycle.isQueuedGoalDelivered(sessionId)', to: '', probe: keepsAppliedGoalDormant },
  { name: 'Pause waits for its audit to drain', from: 'detach(target.sessionId, registration);',
    to: 'await retire(target.sessionId, registration);', probe: pausesWhileAuditIsHeld },
  { name: 'event drain on stop', from: 'await previous.host.drain();', to: '', probe: drainsGoalEvents },
])('the $name probe rejects a disposable defective composition', async (mutation) => {
  const copy = await fs.mkdtemp('/tmp/opencode/bot-queue-goal-mutant-');
  copies.push(copy);
  const changed = await mutationModule(copy, { module: './work-queue-goals.ts', ...mutation });
  await expect(mutation.probe(changed.createBotWorkGoalQueues)).rejects.toMatchObject({ name: 'AssertionError' });
  vi.restoreAllMocks();
  await mutation.probe();
});
