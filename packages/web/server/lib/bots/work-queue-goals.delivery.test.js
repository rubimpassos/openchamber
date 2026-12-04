import fs from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { queueGoalFixture } from './work-queue-goals.test-support.js';
import { readGoalAttempts } from './work-goal-audit-host.test-support.js';
import { failWrite } from './work-goal-lifecycle.test-support.js';
import { mutationModule } from './native-work-correction.test-support.js';

const remaining = '{"all_done":false,"remaining":true,"needs_user":false}';

it.each(['remove', 'take', 'resume'])('keeps an unsent prepared goal dormant after %s', async (action) => {
  const f = await queueGoalFixture();
  const queued = await f.enqueue('Verify calculator addition with zero.');
  f.faults.synthetic = true;
  await f.idle();
  const active = (await f.composition.goals.read(f.sessionId)).change;
  switch (action) {
    case 'remove': await (await f.queue()).remove(f.sessionId, queued.itemId); break;
    case 'take': await (await f.queue()).take(f.sessionId, queued.itemId); break;
    case 'resume': {
      const paused = await f.composition.goals.apply(f.sessionId, {
        action: 'pause', changeId: 'pause', expected: active.registration,
      });
      await f.composition.goals.apply(f.sessionId, {
        action: 'resume', changeId: 'resume', expected: paused.registration,
      });
      break;
    }
    default: throw new Error('Unexpected management action');
  }
  f.completed();
  f.state.answer = remaining;

  await f.composition.recover(f.sessionId);
  f.emit();
  await f.flush();

  expect(f.state.prompts).toEqual([]);
  expect(f.state.generations).toEqual([]);
  expect((await f.composition.goals.read(f.sessionId)).change.queueOperationId).toBe(`queue:${queued.itemId}`);
});

it('keeps a valid generation running after a stale lifecycle command is rejected', async () => {
  const f = await queueGoalFixture();
  await f.enqueue('Verify calculator addition with zero.');
  await f.idle();
  const active = (await f.composition.goals.read(f.sessionId)).change;
  f.completed();
  f.state.answer = remaining;
  await expect(f.composition.goals.apply(f.sessionId, {
    action: 'pause', changeId: 'stale-pause', expected: { ...active.registration, generation: 99 },
  })).rejects.toMatchObject({ code: 'BOT_WORK_GOAL_LIFECYCLE_CHANGED' });

  f.emit();
  await f.flush();

  expect(f.state.prompts).toHaveLength(2);
  expect((await f.composition.goals.read(f.sessionId)).change.registration).toEqual(active.registration);
});

it('preserves native reordering when an earlier prepared goal follows a newer delivered goal', async () => {
  const f = await queueGoalFixture();
  const text = 'Verify calculator addition. '.repeat(300);
  const a = await f.enqueue(text);
  const b = await f.enqueue('Verify calculator subtraction.');
  f.faults.synthetic = true;
  await f.idle();
  f.faults.synthetic = false;
  await (await f.queue()).reorder(f.sessionId, [b.itemId, a.itemId]);

  await f.idle();
  expect(f.state.prompts.map((prompt) => prompt.text)).toEqual(['Verify calculator subtraction.']);
  await f.idle();

  expect(f.state.prompts.map((prompt) => prompt.text)).toEqual(['Verify calculator subtraction.', text]);
  expect(f.state.generations).toHaveLength(1);
  const latest = (await f.composition.goals.read(f.sessionId)).change;
  expect(latest).toMatchObject({ queueOperationId: `queue:${a.itemId}`, registration: { generation: 3 } });
  expect((await f.queue()).snapshot().sessions).toEqual([]);
});

it.each(['acknowledgement', 'type', 'response', 'receipt'])('claims before initial native delivery and refuses a lost %s after reconstruction', async (lost) => {
  const f = await queueGoalFixture();
  const queued = await f.enqueue('Verify calculator addition with zero.');
  let attemptsAtSend;
  f.state.beforePrompt = async () => {
    attemptsAtSend = await readGoalAttempts(f.dataDir, f.sessionId);
    if (lost === 'acknowledgement') f.state.promptReply = { id: 'wrong', sessionID: f.sessionId, type: 'user' };
    if (lost === 'type') f.state.promptReply = { id: f.state.prompts.at(-1).id, sessionID: f.sessionId, type: 'assistant' };
    if (lost === 'response') throw new Error('Controlled lost native acknowledgement');
  };
  if (lost === 'receipt') failWrite('work-goal-authority', (record) => record.attempts.at(-1)?.outcome?.kind === 'submitted');

  await f.idle();

  expect(attemptsAtSend).toMatchObject([{ state: 'pending', attempt: { kind: 'queued', operationId: `queue:${queued.itemId}` } }]);
  expect(await readGoalAttempts(f.dataDir, f.sessionId)).toMatchObject([
    lost === 'receipt' ? { state: 'pending' } : { state: 'settled', outcome: { kind: 'uncertain' } },
  ]);
  expect(f.state.prompts).toHaveLength(1);
  f.state.promptReply = null;
  vi.restoreAllMocks();
  await f.reopen();
  await f.flush();
  expect(f.state.prompts).toHaveLength(1);
  expect((await (await f.queue()).sessionSnapshot(f.sessionId)).items[0].id).toBe(queued.itemId);
  f.completed();
  f.state.answer = remaining;
  await f.composition.recover(f.sessionId);
  f.emit();
  await f.flush();
  expect(f.state.prompts).toHaveLength(1);
});

it('retains native command ordering and its void acknowledgement without falling back to a prompt', async () => {
  const f = await queueGoalFixture();
  const queued = await f.enqueue('/calculate verify zero');

  await f.idle();

  expect(f.commands).toEqual([{ name: 'calculate', text: 'verify zero' }]);
  expect(f.state.prompts).toEqual([]);
  expect((await f.queue()).snapshot().sessions).toEqual([]);
  expect(await readGoalAttempts(f.dataDir, f.sessionId)).toMatchObject([{
    state: 'settled', attempt: { kind: 'queued', operation: 'command', operationId: `queue:${queued.itemId}` },
    outcome: { kind: 'submitted', receipt: { id: `queue:${queued.itemId}:command:` } },
  }]);
  f.state.answer = remaining;
  f.completed();
  f.emit();
  await f.flush();
  expect(f.state.prompts).toHaveLength(1);
});

it('refuses the queued prompt when another goal replaces its preparation during briefing', async () => {
  const f = await queueGoalFixture();
  const queued = await f.enqueue('Verify calculator addition.');
  const respond = f.state.respond;
  let replaced = false;
  f.state.respond = async (input) => {
    if (!replaced && input.route.endsWith('/synthetic')) {
      replaced = true;
      const active = (await f.composition.goals.read(f.sessionId)).change;
      await f.composition.goals.apply(f.sessionId, {
        action: 'replace', changeId: 'replace-before-send', expected: active.registration,
        preparation: { objective: 'Verify calculator subtraction.', modelID: 'flash', tokenBudget: null },
      });
    }
    return respond(input);
  };

  await f.idle();

  expect(f.state.prompts).toEqual([]);
  expect((await (await f.queue()).sessionSnapshot(f.sessionId)).items[0].id).toBe(queued.itemId);
  expect((await f.composition.goals.read(f.sessionId)).change.changeId).toBe('replace-before-send');
});

it('does not refit an uncertain queued objective when reordering places another goal before it', async () => {
  const f = await queueGoalFixture();
  const a = await f.enqueue('Verify calculator addition. '.repeat(300));
  const b = await f.enqueue('Verify calculator subtraction.');
  failWrite('work-goal-lifecycle', (record) => record.changes.at(-1).generated !== null);
  await f.idle();
  vi.restoreAllMocks();
  await (await f.queue()).reorder(f.sessionId, [b.itemId, a.itemId]);
  await f.idle();
  expect(f.state.prompts.map((prompt) => prompt.text)).toEqual(['Verify calculator subtraction.']);

  await f.idle();

  expect(f.state.generations).toHaveLength(1);
  expect(f.state.prompts.map((prompt) => prompt.text)).toEqual(['Verify calculator subtraction.']);
  expect((await (await f.queue()).sessionSnapshot(f.sessionId)).items[0].id).toBe(a.itemId);
  f.state.answer = remaining;
  f.completed();
  f.emit();
  await f.flush();
  expect(f.state.prompts).toHaveLength(2);
});

async function finishesPendingResume(create) {
  const f = await queueGoalFixture(create);
  await f.enqueue('Verify calculator addition.');
  f.faults.synthetic = true;
  await f.idle();
  const active = (await f.composition.goals.read(f.sessionId)).change;
  const paused = await f.composition.goals.apply(f.sessionId, {
    action: 'pause', changeId: 'pause', expected: active.registration,
  });
  const refuseResume = (record) => {
    const entry = record.changes.at(-1);
    return entry.action === 'resume' && entry.phase === 'applied';
  };
  failWrite('work-goal-lifecycle', refuseResume);
  await expect(f.composition.goals.apply(f.sessionId, {
    action: 'resume', changeId: 'resume', expected: paused.registration,
  })).rejects.toThrow('Controlled state write failed');
  vi.restoreAllMocks();
  failWrite('work-goal-lifecycle', refuseResume);
  f.faults.synthetic = false;

  await f.reopen();
  await f.flush();
  expect(f.synthetics.size).toBe(0);
  expect(f.state.prompts).toEqual([]);
  vi.restoreAllMocks();
  await f.reopen();
  await f.flush();

  expect(f.state.prompts).toHaveLength(1);
  expect((await f.composition.goals.read(f.sessionId)).change)
    .toMatchObject({ action: 'resume', phase: 'applied', registration: { generation: 3 } });
}
it('finishes a pending Resume before the queue can append its briefing or prompt', () => finishesPendingResume());

const copies = [];
afterEach(async () => { await Promise.all(copies.splice(0).map((copy) => fs.rm(copy, { recursive: true, force: true }))); });
it.each([
  { name: 'pending Resume recovery', from: "if (previous.phase !== 'applied') await lifecycle.recover(input.sessionID);",
    to: '', probe: finishesPendingResume },
])('the $name probe rejects its defective composition', async (mutation) => {
  const copy = await fs.mkdtemp('/tmp/opencode/bot-queue-transition-mutant-');
  copies.push(copy);
  const changed = await mutationModule(copy, { module: './work-queue-goals.ts', ...mutation });
  await expect(mutation.probe(changed.createBotWorkGoalQueues)).rejects.toMatchObject({ name: 'AssertionError' });
  vi.restoreAllMocks();
  await mutation.probe();
});
