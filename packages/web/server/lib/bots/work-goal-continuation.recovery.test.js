import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { auditFixture, readGoalAttempts } from './work-goal-audit-host.test-support.js';
import { deferred, failWrite } from './work-goal-lifecycle.test-support.js';
import { createBotWorkGoalAuditHost } from './work-goal-audit-host.js';
import { assistantRecord } from '../session-goal/runtime.fixture.js';
import { mutationModule } from './native-work-correction.test-support.js';

const remaining = '{"all_done":false,"remaining":true,"needs_user":false}';
const lost = ['transport', 'missing-id', 'wrong-id', 'wrong-session', 'wrong-type', 'receipt-write'];
async function retainUnknown(failure, createLifecycle) {
    const f = await auditFixture({ answer: remaining, createLifecycle });
    switch (failure) {
      case 'transport': f.state.beforePrompt = async () => { throw new Error('Controlled acknowledgement loss'); }; break;
      case 'missing-id': f.state.promptReply = {}; break;
      case 'wrong-id': f.state.promptReply = { id: 'msg_other', sessionID: f.targetSessionId, type: 'user' }; break;
      case 'wrong-session':
      case 'wrong-type':
        f.state.beforePrompt = async () => {
          f.state.promptReply = { id: f.state.prompts.at(-1)?.id,
            sessionID: failure === 'wrong-session' ? 'ses_other' : f.targetSessionId,
            type: failure === 'wrong-type' ? 'synthetic' : 'user' };
        };
        break;
      case 'receipt-write':
        failWrite('work-goal-authority', (record) =>
          record.attempts.some((entry) => entry.state === 'settled' && entry.attempt.kind === 'continuation'));
        break;
      default: throw new Error(`Unexpected acknowledgement failure ${failure}`);
    }
    f.emit();
    await f.flush();
    vi.restoreAllMocks();
    const metadata = await f.reopen().readSessionMetadata(f.targetSessionId);
    expect(metadata.openchamber.goal.turnsUsed).toBe(1);
    expect(f.state.prompts).toHaveLength(1);
    const attempts = (await readGoalAttempts(f.dataDir, f.targetSessionId))
      .filter(({ attempt }) => attempt.kind === 'continuation');
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject(failure === 'receipt-write'
      ? { state: 'pending' } : { state: 'settled', outcome: { kind: 'uncertain' } });
    f.host.stop();
    const restored = await createBotWorkGoalAuditHost({
      goals: f.reopen(), sessionId: f.targetSessionId, registration: f.active.registration, events: f.events,
      timing: { kickoffQuietMs: 1, idleQuietMs: 1 },
    });
    try {
      await restored.recover();
      await vi.advanceTimersByTimeAsync(1);
      await restored.drain();
      // A later independent tail still cannot turn a pending/uncertain effect into permission to retry.
      f.state.messages.set(f.targetSessionId, [{ ...f.report, id: 'msg_later_report' }]);
      f.emit();
      await vi.advanceTimersByTimeAsync(1);
      await restored.drain();
      expect(f.state.prompts).toHaveLength(1);
      expect(f.state.generations).toHaveLength(1);
      expect(await f.reopen().readSessionMetadata(f.targetSessionId)).toEqual(metadata);
    } finally { restored.stop(); await restored.drain(); }
}
it.each(lost)('keeps the reservation and refuses reconstruction replay after %s acknowledgement failure',
  async (failure) => { await retainUnknown(failure); });

it('does not dispatch when persistence of the continuation claim fails', async () => {
  const f = await auditFixture({ answer: remaining });
  failWrite('work-goal-authority', (record) =>
    record.attempts.some((entry) => entry.state === 'pending' && entry.attempt.kind === 'continuation'));

  f.emit();
  await f.flush();
  vi.restoreAllMocks();

  expect(f.state.prompts).toEqual([]);
  expect((await f.reopen().readSessionMetadata(f.targetSessionId)).openchamber.goal.turnsUsed).toBe(0);
});

const changes = ['resume', 'replace'];
async function staleReservation(action, createLifecycle) {
    const f = await auditFixture({ answer: remaining, createLifecycle });
    let reads = 0;
    let next = null;
    let nextMetadata;
    f.state.beforeMessages = async () => {
      if (++reads !== 2) return;
      const applied = await f.owner.apply(f.targetSessionId, action === 'resume'
        ? { action, changeId: action, expected: f.active.registration }
        : { action, changeId: action, expected: f.active.registration,
          preparation: { objective: 'Verify calculator subtraction.', modelID: 'flash', tokenBudget: 123 } });
      next = applied.registration;
      if (action === 'resume' && applied.goal) {
        const bound = await f.owner.bindRuntime(f.targetSessionId, applied.registration);
        await bound.persistSessionGoal(f.targetSessionId, f.directory, {
          ...applied.goal, turnsUsed: 1, tokensBaseline: 0, tokensCommitted: 0, auditFailStreak: 0,
          evaluationProviderID: '', evaluationModelID: '', driver: '',
        });
      }
      nextMetadata = await f.owner.readSessionMetadata(f.targetSessionId);
    };

    f.emit();
    await f.flush();

    expect(f.state.prompts).toEqual([]);
    expect((await f.reopen().read(f.targetSessionId)).change?.registration).toEqual(next);
    expect(await f.reopen().readSessionMetadata(f.targetSessionId)).toEqual(nextMetadata);
}
it.each(changes)('cannot send or refund a stale reservation after same-session %s at the final tail read',
  async (action) => { await staleReservation(action); });

it.each(changes)('retains acknowledgement across restart and admits a separate %s generation',
  async (action) => {
    const f = await auditFixture({ answer: remaining });
    const entered = deferred();
    const release = deferred();
    f.state.beforePrompt = async () => { entered.resolve(); await release.promise; };
    f.emit();
    await vi.advanceTimersByTimeAsync(1);
    await entered.promise;
    const transition = f.owner.apply(f.targetSessionId, action === 'resume'
      ? { action, changeId: action, expected: f.active.registration }
      : { action, changeId: action, expected: f.active.registration,
        preparation: { objective: 'Verify calculator subtraction.', modelID: 'flash', tokenBudget: 123 } });
    release.resolve();
    await f.host.drain();
    const next = await transition;
    f.host.stop();
    const before = (await readGoalAttempts(f.dataDir, f.targetSessionId))
      .filter(({ attempt }) => attempt.kind === 'continuation');
    expect(before).toMatchObject([{ state: 'settled', outcome: { kind: 'submitted', receipt: { id: f.state.prompts[0]?.id } } }]);
    expect(next.goal?.id === f.active.goal.id).toBe(action === 'resume');
    f.state.beforePrompt = async () => {};
    f.state.messages.set(f.targetSessionId, [assistantRecord({
      id: 'msg_next_report', sessionID: f.targetSessionId, model: { providerID: 'granted', id: 'flash' },
      time: { created: next.at + 1, completed: next.at + 2 },
      content: [{ type: 'text', text: 'Calculator verification still has work remaining.' }],
      tokens: { input: 7, output: 3, cache: { read: 2, write: 0 } },
    })]);
    const restored = await createBotWorkGoalAuditHost({
      goals: f.reopen(), sessionId: f.targetSessionId, registration: next.registration, events: f.events,
      timing: { kickoffQuietMs: 1 },
    });
    try {
      await restored.recover();
      await vi.advanceTimersByTimeAsync(1);
      await restored.drain();
      const after = (await readGoalAttempts(f.dataDir, f.targetSessionId))
        .filter(({ attempt }) => attempt.kind === 'continuation');
      expect(f.state.prompts).toHaveLength(2);
      expect(after).toHaveLength(2);
      expect(after[0]).toEqual(before[0]);
      expect(after[1]).toMatchObject({ state: 'settled', attempt: { goal: next.registration, reservedTurn: 1 } });
      expect(f.state.prompts[1]?.id).not.toBe(f.state.prompts[0]?.id);
    } finally { restored.stop(); await restored.drain(); }
  });

const copies = [];
afterEach(async () => {
  await Promise.all(copies.splice(0).map((copy) => fs.rm(copy, { recursive: true, force: true })));
});
const mutations = [
  { name: 'native message identity', from: 'id: z.literal(id)', to: 'id: z.string()',
    probe: (factory) => retainUnknown('wrong-id', factory) },
  { name: 'native session identity', from: 'sessionID: z.literal(sessionId)', to: 'sessionID: z.string()',
    probe: (factory) => retainUnknown('wrong-session', factory) },
  { name: 'native message kind', from: "type: z.literal('user')", to: 'type: z.string()',
    probe: (factory) => retainUnknown('wrong-type', factory) },
  { name: 'uncertain accounting', from: "        throw cause;\n      }\n      if (cause instanceof BotServiceError",
    to: "        return { kind: 'known-unsent' };\n      }\n      if (cause instanceof BotServiceError",
    probe: (factory) => retainUnknown('transport', factory) },
  { name: 'generation at refund commit', from: 'current = await owner.assertCurrent(record, expected);',
    // The stored schema also rejects an old registration. Rebinding it isolates the stale-refund defect.
    to: 'current = record; expected = owner.latest(record).registration;',
    probe: (factory) => staleReservation('resume', factory) },
];
it.each(mutations)('the $name probe rejects its disposable defect and passes with the owner', async (mutation) => {
  const copy = await fs.mkdtemp('/tmp/opencode/bot-goal-continuation-');
  copies.push(copy);
  const binding = path.join(copy, 'binding');
  const lifecycle = path.join(copy, 'lifecycle');
  await Promise.all([fs.mkdir(binding), fs.mkdir(lifecycle)]);
  await mutationModule(binding, { module: './work-goal-runtime-binding.ts', ...mutation });
  const changed = await mutationModule(lifecycle, {
    module: './work-goal-lifecycle.ts', name: mutation.name,
    from: "'./work-goal-runtime-binding.js'", to: JSON.stringify(pathToFileURL(path.join(binding, 'correction-mutant.mjs')).href),
  });

  await expect(mutation.probe(changed.createBotWorkGoalLifecycle)).rejects.toMatchObject({ name: 'AssertionError' });
  vi.restoreAllMocks();
  await mutation.probe();
});
