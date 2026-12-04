import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { botInputDigest } from './effect-owner.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { createBotWorkGoalAuthority } from './work-goal-authority.js';
import type { BotWorkGoalAttempt, BotWorkGoalChange, BotWorkGoalOutcome } from './work-goal-authority.js';
import type { BotWorkQueueTarget } from './work-queue.js';

type AttemptPatch =
  | Pick<BotWorkGoalAttempt, 'inputDigest'>
  | Pick<BotWorkGoalAttempt, 'providerID'>
  | Pick<BotWorkGoalAttempt, 'modelID'>
  | Pick<Extract<BotWorkGoalAttempt, { kind: 'continuation' }>, 'reservedTurn'>;

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});
const target: BotWorkQueueTarget = {
  sessionId: 'ses_work', capture: {
    spaceId: 'abcdef123456', rootSessionId: 'ses_root', botId: 'bot', projectId: 'project',
    hostDirectory: '/fixture/project', directory: '/spaces/abcdef123456/work', providerID: 'provider',
  },
};
const initial: BotWorkGoalChange = {
  changeId: 'create', goalId: 'goal', inputDigest: botInputDigest({ objective: 'Finish the fixture' }), previousGeneration: null,
};
const outcomes: readonly BotWorkGoalOutcome[] = [
  { kind: 'known-unsent', code: 'ACCESS_REFUSED' },
  { kind: 'submitted', receipt: { id: 'ack_fixture' } },
  { kind: 'uncertain', code: 'ACK_LOST' },
];
const deferred = () => {
  let resolve = () => {};
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
};
async function fixture() {
  const dataDir = await fs.mkdtemp('/tmp/opencode/bot-work-goal-');
  roots.push(dataDir);
  const access = { allowed: true, active: true, checks: 0 };
  const options = {
    dataDir,
    withCurrentAccess: async <Result>(_target: BotWorkQueueTarget, _attempt: BotWorkGoalAttempt, commit: () => Promise<Result>) => {
      access.checks += 1;
      if (!access.allowed) throw new Error('Access revoked');
      if (!access.active) throw new Error('Goal paused');
      return commit();
    },
  };
  const owner = createBotWorkGoalAuthority(options);
  const goal = await owner.register(target, initial);
  const attempt: BotWorkGoalAttempt = {
    goal, attemptId: 'attempt_1', kind: 'continuation', reservedTurn: 1,
    inputDigest: botInputDigest({ tail: 'message_1', prompt: 'Continue' }), providerID: 'provider', modelID: 'model',
  };
  const file = path.join(dataDir, 'bots/work-goal-authority', `${digestMutationInput({ sessionId: target.sessionId })}.json`);
  return { owner, options, attempt, access, file };
}

it.each(outcomes)('replays a settled $kind acknowledgement after reconstruction without a new admission', async (outcome: BotWorkGoalOutcome) => {
  const { owner, options, attempt, access } = await fixture();
  expect(await owner.claim(target, attempt)).toEqual({ kind: 'claimed' });
  await owner.settle(target, { attempt, outcome });
  access.allowed = false;
  const reconstructed = createBotWorkGoalAuthority(options);

  expect(await reconstructed.register(target, initial)).toEqual(attempt.goal);
  expect(await reconstructed.claim(target, attempt)).toEqual({ kind: 'settled', outcome });
  expect(await reconstructed.settle(target, { attempt, outcome })).toEqual(outcome);
  expect(access.checks).toBe(1);
  if (outcome.kind === 'uncertain') {
    access.allowed = true;
    await expect(reconstructed.claim(target, { ...attempt, attemptId: 'another' }))
      .rejects.toMatchObject({ code: 'BOT_WORK_GOAL_ATTEMPT_UNRESOLVED' });
  }
});

it('retains a pending attempt across reconstruction and refuses a second execution', async () => {
  const { owner, options, attempt, access } = await fixture();
  await owner.claim(target, attempt);
  const reconstructed = createBotWorkGoalAuthority(options);

  expect(await reconstructed.claim(target, attempt)).toEqual({ kind: 'pending' });
  await expect(reconstructed.claim(target, { ...attempt, attemptId: 'another' }))
    .rejects.toMatchObject({ code: 'BOT_WORK_GOAL_ATTEMPT_UNRESOLVED' });
  expect(access.checks).toBe(2);
});

it.each(['resume', 'replacement'])('orders %s generations ahead of stale claims and settlements', async (changeId: 'resume' | 'replacement') => {
  const { owner, options, attempt } = await fixture();
  await owner.claim(target, attempt);
  const change = {
    ...initial, changeId, previousGeneration: 1,
    goalId: changeId === 'resume' ? initial.goalId : 'replacement_goal',
  };
  const renewed = await owner.register(target, change);
  const next = { ...attempt, goal: renewed, attemptId: 'new_attempt' };
  await owner.claim(target, next);

  expect(renewed.generation).toBe(2);
  expect(await createBotWorkGoalAuthority(options).register(target, change)).toEqual(renewed);
  await expect(owner.claim(target, { ...attempt, attemptId: 'stale_attempt' }))
    .rejects.toMatchObject({ code: 'BOT_WORK_GOAL_GENERATION_CHANGED' });
  await expect(owner.settle(target, { attempt, outcome: { kind: 'known-unsent', code: 'UNSENT' } }))
    .rejects.toMatchObject({ code: 'BOT_WORK_GOAL_GENERATION_CHANGED' });
  await expect(owner.settle(target, { attempt: { ...next, goal: attempt.goal }, outcome: { kind: 'submitted', receipt: { id: 'stale' } } }))
    .rejects.toMatchObject({ code: 'BOT_WORK_GOAL_ATTEMPT_CHANGED' });
  await expect(owner.register(target, { ...change, changeId: 'stale_resume' }))
    .rejects.toMatchObject({ code: 'BOT_WORK_GOAL_GENERATION_CHANGED' });
  expect(await owner.claim(target, next)).toEqual({ kind: 'pending' });
});

it.each(['spaceId', 'rootSessionId', 'botId', 'projectId', 'hostDirectory', 'directory', 'providerID'] as const)(
  'rejects a changed captured %s for the registered canonical session', async (field: keyof BotWorkQueueTarget['capture']) => {
    const { owner, attempt } = await fixture();
    const capture = { ...target.capture, [field]: `${target.capture[field]}_changed` };
    if (field === 'spaceId') {
      capture.spaceId = '123456abcdef';
      capture.directory = '/spaces/123456abcdef/work';
    }
    const changed = { ...target, capture };

    await expect(owner.claim(changed, attempt)).rejects.toMatchObject({ code: 'BOT_WORK_GOAL_TARGET_CHANGED' });
  },
);

it.each([
  { inputDigest: botInputDigest('changed input') }, { providerID: 'other' }, { modelID: 'other' }, { reservedTurn: 2 },
])('refuses changed attempt metadata %j instead of replaying or settling it', async (changed: AttemptPatch) => {
  const { owner, attempt } = await fixture();
  await owner.claim(target, attempt);
  const altered = { ...attempt, ...changed };

  await expect(owner.claim(target, altered)).rejects.toMatchObject({ code: 'BOT_WORK_GOAL_ATTEMPT_CHANGED' });
  await expect(owner.settle(target, { attempt: altered, outcome: { kind: 'submitted', receipt: { id: 'wrong' } } }))
    .rejects.toMatchObject({ code: 'BOT_WORK_GOAL_ATTEMPT_CHANGED' });
});

it.each(['allowed', 'active'] as const)('requires fresh %s admission without leaving a claimed attempt after refusal', async (field: 'allowed' | 'active') => {
  const { owner, attempt, access } = await fixture();
  access[field] = false;
  await expect(owner.claim(target, attempt)).rejects.toThrow(field === 'allowed' ? 'Access revoked' : 'Goal paused');
  access[field] = true;

  expect(await owner.claim(target, attempt)).toEqual({ kind: 'claimed' });
  expect(access.checks).toBe(2);
});

it('rechecks generation after asynchronous admission and releases every state lock before returning a claim', async () => {
  const { owner, options, attempt } = await fixture();
  const entered = deferred();
  const release = deferred();
  const waiting = createBotWorkGoalAuthority({ ...options, withCurrentAccess: async (_target, _attempt, commit) => {
    entered.resolve();
    await release.promise;
    return commit();
  } });
  const pending = waiting.claim(target, attempt);
  await entered.promise;
  const renewed = await owner.register(target, { ...initial, changeId: 'resume', previousGeneration: 1 });
  release.resolve();

  await expect(pending).rejects.toMatchObject({ code: 'BOT_WORK_GOAL_GENERATION_CHANGED' });
  const next = { ...attempt, goal: renewed };
  expect(await owner.claim(target, next)).toEqual({ kind: 'claimed' });
  // Settlement reenters both disk locks; a retained claim lock would deadlock.
  expect(await owner.settle(target, { attempt: next, outcome: { kind: 'known-unsent', code: 'STOPPED' } }))
    .toEqual({ kind: 'known-unsent', code: 'STOPPED' });
});

it('permits exactly one claimant across independent owner instances', async () => {
  const { owner, options, attempt } = await fixture();

  const results = await Promise.all([owner.claim(target, attempt), createBotWorkGoalAuthority(options).claim(target, attempt)]);

  expect(results.map(({ kind }) => kind).sort()).toEqual(['claimed', 'pending']);
});

it('rejects changed registration input and immutable settlement outcomes', async () => {
  const { owner, attempt } = await fixture();
  await owner.claim(target, attempt);
  await owner.settle(target, { attempt, outcome: { kind: 'submitted', receipt: { id: 'ack' } } });

  await expect(owner.register(target, { ...initial, inputDigest: botInputDigest('other objective') }))
    .rejects.toMatchObject({ code: 'BOT_WORK_GOAL_REGISTRATION_CHANGED' });
  await expect(owner.settle(target, { attempt, outcome: { kind: 'known-unsent', code: 'LATE_REFUSAL' } }))
    .rejects.toMatchObject({ code: 'BOT_WORK_GOAL_SETTLEMENT_CHANGED' });
});

it('preserves an unsettled claim when the receipt write fails and cleans the temporary file', async () => {
  const { owner, options, attempt, file } = await fixture();
  await owner.claim(target, attempt);
  const original = await fs.readFile(file);
  const settlement = { attempt, outcome: { kind: 'submitted', receipt: { id: 'ack' } } as const };
  const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('Fixture rename failed'));
  try {
    await expect(owner.settle(target, settlement)).rejects.toThrow('Fixture rename failed');
  } finally { rename.mockRestore(); }

  expect(await fs.readFile(file)).toEqual(original);
  expect(await createBotWorkGoalAuthority(options).claim(target, attempt)).toEqual({ kind: 'pending' });
  expect((await fs.readdir(path.dirname(file))).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  expect(await owner.settle(target, settlement)).toEqual(settlement.outcome);
});

it.each(['{', 'null', '{"version":2}'])('refuses malformed persisted state %s without replacing it', async (raw: string) => {
  const { owner, attempt, file } = await fixture();
  await fs.writeFile(file, raw);

  await expect(owner.claim(target, attempt)).rejects.toThrow();
  expect(await fs.readFile(file, 'utf8')).toBe(raw);
});

it('validates generation, attempt and receipt metadata before any claim or settlement', async () => {
  const { owner, attempt, access, file } = await fixture();
  const original = await fs.readFile(file);

  await expect(owner.register(target, { ...initial, previousGeneration: 0 })).rejects.toThrow();
  await expect(owner.claim(target, { ...attempt, goal: { ...attempt.goal, generation: 0 } })).rejects.toThrow();
  await expect(owner.claim(target, { ...attempt, inputDigest: 'invalid' })).rejects.toThrow();
  await expect(owner.settle(target, { attempt, outcome: { kind: 'submitted', receipt: { id: 'x'.repeat(201) } } })).rejects.toThrow();
  expect(access.checks).toBe(0);
  expect(await fs.readFile(file)).toEqual(original);
});
