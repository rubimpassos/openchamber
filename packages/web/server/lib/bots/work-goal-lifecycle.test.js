import fs from 'node:fs/promises';
import { expect, it } from 'vitest';
import { fixture, deferred } from './work-goal-lifecycle.test-support.js';
import { SmallModelAdmissionRefusedError } from '../small-model/index.js';

it('fits in the recorded Space and reconstructs exact active host goal metadata', async () => {
  const f = await fixture();

  const active = await f.owner.apply(f.sessionId, f.command());

  expect(active).toMatchObject({ phase: 'applied', action: 'create',
    registration: { generation: 1, goalId: active.goal.id },
    goal: { status: 'active', objectiveFile: true, objective: '', tokenBudget: 123, turnsUsed: 0 } });
  expect(f.state.generations).toHaveLength(1);
  expect(f.state.generations[0].directory).toBe(encodeURIComponent(f.directory));
  expect(await fs.readFile(f.objectiveFile(active.objectiveKey), 'utf8')).toBe('The calculator and its tests work.');
  expect((await f.reopen().read(f.sessionId)).change).toEqual(active);
  expect(await f.reopen().readSessionMetadata(f.sessionId)).toEqual({ openchamber: { goal: active.goal } });
  expect(await f.reopen().readObjective(f.sessionId)).toBe('The calculator and its tests work.');
  expect(await f.reopen().apply(f.sessionId, f.command())).toEqual(active);
  expect(f.state.generations).toHaveLength(1);
  expect(f.state.sessions.get(f.sessionId).metadata).toEqual({ openchamber: { retained: 'unchanged' } });
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

it('pauses and resumes the same goal with new durable generations and fresh active inference', async () => {
  const f = await fixture();
  const first = await f.owner.apply(f.sessionId, f.command('create', 'Finish the calculator.'));
  const priorChecker = await f.owner.inference(f.sessionId, {
    registration: first.registration, requestId: 'prior-check', kind: 'audit',
  });

  const paused = await f.owner.apply(f.sessionId, { action: 'pause', changeId: 'pause', expected: first.registration });
  expect(paused.goal).toMatchObject({ id: first.goal.id, status: 'paused' });
  expect((await f.reopen().read(f.sessionId)).change).toEqual(paused);
  const resumed = await f.reopen().apply(f.sessionId, { action: 'resume', changeId: 'resume', expected: paused.registration });
  await expect(priorChecker.generateSmallModelText({ prompt: 'Check the calculator' })).rejects.toBeInstanceOf(SmallModelAdmissionRefusedError);
  const checker = await f.reopen().inference(f.sessionId, {
    registration: resumed.registration, requestId: 'current-check', kind: 'audit',
  });
  await checker.generateSmallModelText({ prompt: 'Check the calculator' });

  expect(resumed.registration.generation).toBe(3);
  expect(resumed.goal).toEqual({ ...first.goal, statusReason: 'resumed', updatedAt: resumed.at });
  expect(resumed.objectiveKey).toBe(first.objectiveKey);
  expect(await f.owner.readObjective(f.sessionId)).toBe('Finish the calculator.');
  expect(f.state.generations).toHaveLength(1);
});

it('replaces a pending fit without accepting its late result or holding the work lock during inference', async () => {
  const f = await fixture();
  const entered = deferred();
  const release = deferred();
  f.state.beforeGeneration = async () => { entered.resolve(); await release.promise; };
  const pending = f.owner.apply(f.sessionId, f.command());
  const refused = expect(pending).rejects.toBeInstanceOf(SmallModelAdmissionRefusedError);
  await entered.promise;
  const preparing = (await f.owner.read(f.sessionId)).change;
  expect(await f.owner.readSessionMetadata(f.sessionId)).toBeNull();

  const replacement = await f.owner.apply(f.sessionId, {
    action: 'replace', changeId: 'replace', expected: preparing.registration,
    preparation: { objective: 'Verify the replacement.', modelID: 'flash', tokenBudget: null },
  });
  release.resolve();
  await refused;

  expect(replacement.registration.generation).toBe(2);
  expect(replacement.goal.id).not.toBe(preparing.goalId);
  expect((await f.reopen().read(f.sessionId)).change).toEqual(replacement);
  expect(await f.owner.readObjective(f.sessionId)).toBe('Verify the replacement.');
  expect(f.state.objectives.map(({ content }) => content)).toEqual(['Verify the replacement.']);
  expect(f.state.generations).toHaveLength(1);
});

it('pauses pending creation and resumes it explicitly without accepting the pre-Pause result', async () => {
  const f = await fixture();
  const entered = deferred();
  const release = deferred();
  f.state.beforeGeneration = async () => { entered.resolve(); await release.promise; };
  const pending = f.owner.apply(f.sessionId, f.command());
  const refused = expect(pending).rejects.toBeInstanceOf(SmallModelAdmissionRefusedError);
  await entered.promise;
  const preparing = (await f.owner.read(f.sessionId)).change;
  const paused = await f.owner.apply(f.sessionId, { action: 'pause', changeId: 'pause', expected: preparing.registration });
  release.resolve();
  await refused;
  f.state.beforeGeneration = async () => {};

  const resumed = await f.reopen().apply(f.sessionId, { action: 'resume', changeId: 'resume', expected: paused.registration });

  expect(paused.goal).toBeNull();
  expect(resumed.goal).toMatchObject({ id: preparing.goalId, status: 'active' });
  expect(resumed.registration.generation).toBe(3);
  expect(f.state.generations).toHaveLength(2);
  expect(f.state.objectives).toHaveLength(1);
});

it('isolates a late objective write from replacement storage and refuses stale activation', async () => {
  const f = await fixture();
  const entered = deferred();
  const release = deferred();
  let priorKey;
  f.state.beforeObjective = async (key) => {
    if (!priorKey) { priorKey = key; entered.resolve(); await release.promise; }
  };
  const pending = f.owner.apply(f.sessionId, f.command('create', 'Prior objective.'));
  const refused = expect(pending).rejects.toMatchObject({ code: 'BOT_WORK_GOAL_LIFECYCLE_CHANGED' });
  await entered.promise;
  const preparing = (await f.owner.read(f.sessionId)).change;

  const replacement = await f.owner.apply(f.sessionId, {
    action: 'replace', changeId: 'replace', expected: preparing.registration,
    preparation: { objective: 'Current objective.', modelID: 'flash', tokenBudget: null },
  });
  release.resolve();
  await refused;

  expect(await f.reopen().readObjective(f.sessionId)).toBe('Current objective.');
  expect(await fs.readFile(f.objectiveFile(priorKey), 'utf8')).toBe('Prior objective.');
  expect((await f.owner.read(f.sessionId)).change).toEqual(replacement);
});

it.each(['disabled', 'project', 'space', 'model', 'archived', 'selection'])('refuses current %s admission before fitting or activation', async (change) => {
  const f = await fixture();
  switch (change) {
    case 'disabled': f.state.bot = { ...f.state.bot, enabled: false }; break;
    case 'project': f.state.bot = { ...f.state.bot, projects: {} }; break;
    case 'space': f.state.spaceGranted = false; break;
    case 'model': f.state.modelEnabled = false; break;
    case 'archived': f.state.archived = true; break;
    case 'selection': f.state.settings = { smallModelUseDefault: false, smallModelOverride: 'other/flash' }; break;
    default: throw new Error(`Unexpected case ${change}`);
  }

  await expect(f.owner.apply(f.sessionId, f.command())).rejects.toThrow();

  expect(f.state.generations).toEqual([]);
  expect(f.state.objectives).toEqual([]);
  expect(f.state.sessions.get(f.sessionId).metadata.openchamber.goal).toBeUndefined();
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

it('preserves existing ordinary goal metadata and refuses a session without native work ownership', async () => {
  const f = await fixture();
  const ordinary = { id: 'ordinary-goal', objective: 'Keep ordinary work.', status: 'active' };
  f.state.sessions.get(f.sessionId).metadata.openchamber.goal = ordinary;

  await expect(f.owner.apply(f.sessionId, f.command())).rejects.toMatchObject({ code: 'BOT_WORK_GOAL_EXISTING_METADATA' });
  await expect(f.owner.apply('ses_ordinary', f.command())).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });

  expect(f.state.sessions.get(f.sessionId).metadata.openchamber.goal).toEqual(ordinary);
  expect((await f.owner.read(f.sessionId)).change).toBeNull();
  expect(f.state.generations).toEqual([]);
});

it('keeps an eligible native auxiliary goal separate from its work root', async () => {
  const f = await fixture();
  const admission = await f.work.admit({ action: 'session.create', callerSessionId: f.sessionId, contextSessionId: f.sessionId,
    input: { prompt: 'Check the calculator.', ownWork: true } });
  const placed = await admission.creation.place({
    directory: '/fixture/project', selection: { model: { providerID: 'granted', modelID: 'flash' } },
  });
  const sessionId = admission.creation.allocation.sessionId;
  await admission.creation.allocation.beforeCreate(placed.directory);
  f.state.sessions.set(sessionId, { id: sessionId, location: { directory: f.directory },
    metadata: { openchamber: { kind: 'operator-child', parentID: f.sessionId } }, time: { created: 1 } });

  const active = await f.owner.apply(sessionId, f.command());

  expect(active.goal.status).toBe('active');
  expect((await f.reopen().read(sessionId)).change).toEqual(active);
  expect(await f.owner.readObjective(sessionId)).toBe('The calculator and its tests work.');
  expect((await f.owner.read(f.sessionId)).change).toBeNull();
  expect(f.state.sessions.get(f.sessionId).metadata).toEqual({ openchamber: { retained: 'unchanged' } });
  expect(f.state.generations).toHaveLength(1);
});

it('preserves ordinary inline fallback when captured objective storage fails', async () => {
  const f = await fixture();
  f.state.objectiveFailure = true;

  const active = await f.owner.apply(f.sessionId, f.command());

  expect(active.goal).toMatchObject({ status: 'active', objectiveFile: false, objective: 'The calculator and its tests work.' });
  expect(await f.reopen().readObjective(f.sessionId)).toBe('The calculator and its tests work.');
  expect(f.state.generations).toHaveLength(1);
});

it('retains immutable change receipts without reactivating an older goal or accepting changed inputs', async () => {
  const f = await fixture();
  const command = f.command('create', 'Initial objective.');
  const first = await f.owner.apply(f.sessionId, command);
  const replacement = await f.owner.apply(f.sessionId, {
    action: 'replace', changeId: 'replace', expected: first.registration,
    preparation: { objective: 'Replacement objective.', modelID: 'flash', tokenBudget: null },
  });

  expect(await f.reopen().apply(f.sessionId, command)).toEqual(first);
  await expect(f.owner.apply(f.sessionId, f.command('create', 'Changed objective.')))
    .rejects.toMatchObject({ code: 'BOT_WORK_GOAL_CHANGE_REUSED' });
  await expect(f.owner.apply(f.sessionId, { action: 'resume', changeId: 'stale', expected: first.registration }))
    .rejects.toMatchObject({ code: 'BOT_WORK_GOAL_LIFECYCLE_CHANGED' });

  expect((await f.owner.read(f.sessionId)).change).toEqual(replacement);
  expect(f.state.objectives).toHaveLength(2);
  expect(f.state.generations).toEqual([]);
});
