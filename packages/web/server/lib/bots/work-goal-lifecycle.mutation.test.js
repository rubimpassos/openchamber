import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { fixture, failWrite } from './work-goal-lifecycle.test-support.js';
import { mutationModule } from './native-work-correction.test-support.js';
import { createBotWorkGoalLifecycle } from './work-goal-lifecycle.js';
import { SmallModelAdmissionRefusedError } from '../small-model/index.js';

const copies = [];
afterEach(async () => {
  await Promise.all(copies.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});
async function mutant(mutation) {
  const directory = await fs.mkdtemp('/tmp/opencode/goal-lifecycle-proof-');
  copies.push(directory);
  const ownerDirectory = path.join(directory, 'owner');
  const lifecycleDirectory = path.join(directory, 'lifecycle');
  await Promise.all([fs.mkdir(ownerDirectory), fs.mkdir(lifecycleDirectory)]);
  await mutationModule(ownerDirectory, { ...mutation, module: './work-goal-owner.ts' });
  return (await mutationModule(lifecycleDirectory, {
    module: './work-goal-lifecycle.ts', name: 'disposable owner',
    from: "'./work-goal-owner.js'",
    to: JSON.stringify(pathToFileURL(path.join(ownerDirectory, 'correction-mutant.mjs')).href),
  })).createBotWorkGoalLifecycle;
}
async function checkModelAdmission(createLifecycle) {
  const f = await fixture(createLifecycle);
  f.state.modelEnabled = false;
  await expect(f.owner.apply(f.sessionId, f.command())).rejects.toBeInstanceOf(SmallModelAdmissionRefusedError);
  expect(f.state.generations).toEqual([]);
}
async function checkReceiptRecovery(createLifecycle) {
  const f = await fixture(createLifecycle);
  failWrite('work-goal-authority', (record) => record.attempts.at(-1)?.outcome?.kind === 'submitted');
  await expect(f.owner.apply(f.sessionId, f.command())).rejects.toBeInstanceOf(SmallModelAdmissionRefusedError);
  vi.restoreAllMocks();
  const active = await f.reopen().recover(f.sessionId);
  expect(active.goal).toMatchObject({ status: 'active', objectiveFile: true });
  expect(f.state.generations).toHaveLength(1);
}

it('the current-model refusal fails without its grant check and passes with the owner', async () => {
  const changed = await mutant({
    name: 'current model grant',
    from: '&& model.id === attempt.modelID && model.enabled !== false',
    to: '&& model.id === attempt.modelID',
  });

  await expect(checkModelAdmission(changed)).rejects.toMatchObject({ name: 'AssertionError' });
  await checkModelAdmission(createBotWorkGoalLifecycle);
});

it('fitting recovery fails without durable returned text and passes with the owner', async () => {
  const changed = await mutant({
    name: 'durable fitting result',
    from: '...(onReturned ? { onReturned } : {}),',
    to: '',
  });

  await expect(checkReceiptRecovery(changed)).rejects.toMatchObject({
    name: 'SmallModelAdmissionRefusedError', cause: { code: 'BOT_WORK_GOAL_INFERENCE_REPLAY' },
  });
  await checkReceiptRecovery(createBotWorkGoalLifecycle);
});
