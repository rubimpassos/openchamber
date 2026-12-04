import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { fixture, failWrite } from './work-goal-lifecycle.test-support.js';
import { botInputDigest } from './effect-owner.js';
import { SmallModelAdmissionRefusedError } from '../small-model/index.js';
import { GoalPreparationRefusedError } from '../session-goal/create.js';

it('recovers the same generation when registration persisted before its lifecycle acknowledgement', async () => {
  const f = await fixture();
  failWrite('work-goal-lifecycle', (record) => record.changes.at(-1).phase === 'preparing');
  await expect(f.owner.apply(f.sessionId, f.command())).rejects.toThrow('Controlled state write failed');
  vi.restoreAllMocks();
  const intent = (await f.owner.read(f.sessionId)).change;
  expect(intent.phase).toBe('registering');

  const active = await f.reopen().recover(f.sessionId);

  expect(active.registration).toMatchObject({ generation: 1, goalId: intent.goalId });
  expect(active.goal).toMatchObject({ id: intent.goalId, createdAt: intent.at, updatedAt: intent.at });
  expect((await f.reopen().read(f.sessionId)).change).toEqual(active);
  expect(f.state.generations).toHaveLength(1);
});

it('recovers exact goal metadata after its failed atomic commit without repeating inference', async () => {
  const f = await fixture();
  failWrite('work-goal-lifecycle', (record) => record.changes.at(-1).phase === 'applied');
  await expect(f.owner.apply(f.sessionId, f.command())).rejects.toThrow('Controlled state write failed');
  vi.restoreAllMocks();
  const prepared = (await f.owner.read(f.sessionId)).change;
  expect(prepared).toMatchObject({ phase: 'preparing', fitted: 'The calculator and its tests work.' });

  const active = await f.reopen().recover(f.sessionId);

  expect(active.registration).toEqual(prepared.registration);
  expect(active.goal).toMatchObject({ id: prepared.goalId, createdAt: prepared.at, updatedAt: prepared.at, objectiveFile: true });
  expect((await f.reopen().read(f.sessionId)).change).toEqual(active);
  expect(await f.reopen().recover(f.sessionId)).toEqual(active);
  expect(f.state.generations).toHaveLength(1);
});

it('settles a retained fitting result after a failed ledger receipt write instead of sending it again', async () => {
  const f = await fixture();
  failWrite('work-goal-authority', (record) => record.attempts.at(-1)?.outcome?.kind === 'submitted');
  await expect(f.owner.apply(f.sessionId, f.command())).rejects.toBeInstanceOf(SmallModelAdmissionRefusedError);
  vi.restoreAllMocks();
  const prepared = (await f.owner.read(f.sessionId)).change;
  expect(prepared.generated.text).toBe('The calculator and its tests work.');

  const active = await f.reopen().recover(f.sessionId);
  const checker = await f.reopen().inference(f.sessionId, {
    registration: active.registration, requestId: 'audit-after-recovery', kind: 'audit',
  });
  await checker.generateSmallModelText({ prompt: 'Check the calculator.' });

  expect(active.goal).toMatchObject({ id: prepared.goalId, status: 'active', objectiveFile: true });
  expect(f.state.generations).toHaveLength(2);
  expect(f.state.generations.map(({ prompt }) => prompt.endsWith('Check the calculator.'))).toEqual([false, true]);
});

it('retains a fitting claim with a lost local result and refuses automatic recovery inference', async () => {
  const f = await fixture();
  failWrite('work-goal-lifecycle', (record) => record.changes.at(-1).generated !== null);
  await expect(f.owner.apply(f.sessionId, f.command())).rejects.toBeInstanceOf(SmallModelAdmissionRefusedError);
  vi.restoreAllMocks();

  await expect(f.reopen().recover(f.sessionId)).rejects.toBeInstanceOf(SmallModelAdmissionRefusedError);

  expect((await f.owner.read(f.sessionId)).change).toMatchObject({ phase: 'preparing', generated: null });
  expect(f.state.generations).toHaveLength(1);
  expect(f.state.objectives).toEqual([]);
});

it('keeps a failed Pause metadata commit pending and recovers that same paused generation', async () => {
  const f = await fixture();
  const first = await f.owner.apply(f.sessionId, f.command('create', 'Finish the calculator.'));
  failWrite('work-goal-lifecycle', (record) => {
    const entry = record.changes.at(-1);
    return entry.phase === 'applied' && entry.action === 'pause';
  });
  await expect(f.owner.apply(f.sessionId, { action: 'pause', changeId: 'pause', expected: first.registration }))
    .rejects.toThrow('Controlled state write failed');
  vi.restoreAllMocks();
  await expect(f.owner.inference(f.sessionId, { registration: first.registration, requestId: 'stale-audit', kind: 'audit' }))
    .rejects.toMatchObject({ code: 'BOT_WORK_GOAL_LIFECYCLE_CHANGED' });

  const paused = await f.reopen().recover(f.sessionId);

  expect(paused.registration.generation).toBe(2);
  expect(paused.goal).toEqual({ ...first.goal, status: 'paused', updatedAt: paused.at });
  expect((await f.reopen().read(f.sessionId)).change).toEqual(paused);
  expect(f.state.generations).toEqual([]);
});

it('does not trim or activate when saving the captured objective preparation loses authority', async () => {
  const f = await fixture();
  failWrite('work-goal-lifecycle', (record) => record.changes.at(-1).fitted === 'Short objective.');

  await expect(f.owner.apply(f.sessionId, f.command('create', 'Short objective.'))).rejects.toBeInstanceOf(GoalPreparationRefusedError);

  expect(f.state.objectives).toEqual([]);
  expect(f.state.generations).toEqual([]);
  vi.restoreAllMocks();
  expect((await f.reopen().read(f.sessionId)).change.phase).toBe('preparing');
});

it('rejects a malformed generation record without replacing it or granting inference', async () => {
  const f = await fixture();
  await f.owner.apply(f.sessionId, f.command('create', 'Short objective.'));
  const file = path.join(f.dataDir, 'bots/work-goal-lifecycle', `${botInputDigest({ sessionId: f.sessionId })}.json`);
  const record = JSON.parse(await fs.readFile(file, 'utf8'));
  record.changes[0].registration.generation = 2;
  const malformed = JSON.stringify(record);
  await fs.writeFile(file, malformed);

  await expect(f.reopen().read(f.sessionId)).rejects.toThrow();

  expect(await fs.readFile(file, 'utf8')).toBe(malformed);
  expect(f.state.generations).toEqual([]);
});
