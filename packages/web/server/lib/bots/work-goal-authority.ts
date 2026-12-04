import path from 'node:path';
import { z } from 'zod';
import { createBotAdapterState } from './adapter-state.js';
import { botInputDigest } from './effect-owner.js';
import { BotServiceError, opaqueId, text } from './services/contracts.js';
import type { BotWorkQueueTarget } from './work-queue.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const generation = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const directory = z.string().min(1).max(4096);
const targetSchema = z.object({
  capture: z.object({
    spaceId: z.string().regex(/^[a-f0-9]{12}$/),
    rootSessionId: opaqueId, botId: opaqueId, projectId: opaqueId,
    hostDirectory: directory, directory, providerID: text,
  }).strict().readonly(),
  sessionId: opaqueId,
}).strict().refine(({ capture }) => capture.directory.startsWith(`/spaces/${capture.spaceId}/`)
  && path.posix.normalize(capture.directory) === capture.directory).readonly();
const changeSchema = z.object({
  changeId: opaqueId, goalId: opaqueId, inputDigest: digest,
  previousGeneration: generation.nullable(),
}).strict().readonly();
const goalSchema = z.object({ goalId: opaqueId, inputDigest: digest, generation }).strict().readonly();
const attemptFields = {
  goal: goalSchema, attemptId: opaqueId, inputDigest: digest, providerID: text, modelID: text,
};
const attemptSchema = z.discriminatedUnion('kind', [
  z.object({ ...attemptFields, kind: z.enum(['fitting', 'audit', 'audit-fallback']) }).strict().readonly(),
  z.object({ ...attemptFields, kind: z.literal('continuation'), reservedTurn: generation }).strict().readonly(),
  z.object({ ...attemptFields, kind: z.literal('queued'), operationId: opaqueId,
    operation: z.enum(['prompt', 'command']) }).strict().readonly(),
]);
const outcomeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('known-unsent'), code: opaqueId }).strict().readonly(),
  z.object({ kind: z.literal('submitted'), receipt: z.object({ id: opaqueId }).strict().readonly() }).strict().readonly(),
  z.object({ kind: z.literal('uncertain'), code: opaqueId }).strict().readonly(),
]);
const entrySchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('pending'), attempt: attemptSchema }).strict().readonly(),
  z.object({ state: z.literal('settled'), attempt: attemptSchema, outcome: outcomeSchema }).strict().readonly(),
]);
const recordSchema = z.object({
  version: z.literal(1), target: targetSchema,
  changes: z.array(changeSchema).min(1).max(256),
  attempts: z.array(entrySchema).max(1024),
}).strict().refine((record) =>
  new Set(record.changes.map(({ changeId }) => changeId)).size === record.changes.length
  && record.changes.every((change, index) => change.previousGeneration === (index === 0 ? null : index))
  && new Set(record.attempts.map(({ attempt }) => attempt.attemptId)).size === record.attempts.length
  && record.attempts.every(({ attempt }) => {
    const change = record.changes[attempt.goal.generation - 1];
    return change?.goalId === attempt.goal.goalId && change.inputDigest === attempt.goal.inputDigest;
  }));

export type BotWorkGoal = z.output<typeof goalSchema>;
export type BotWorkGoalChange = z.output<typeof changeSchema>;
export type BotWorkGoalAttempt = z.output<typeof attemptSchema>;
export type BotWorkGoalOutcome = z.output<typeof outcomeSchema>;
export { targetSchema as botWorkGoalTargetSchema, goalSchema as botWorkGoalSchema, attemptSchema as botWorkGoalAttemptSchema };
export type BotWorkGoalClaim =
  | { readonly kind: 'claimed' }
  | { readonly kind: 'pending' }
  | { readonly kind: 'settled'; readonly outcome: BotWorkGoalOutcome };
type Record = z.output<typeof recordSchema>;
type Options = {
  readonly dataDir: string;
  readonly withCurrentAccess: <Result>(target: BotWorkQueueTarget, attempt: BotWorkGoalAttempt,
    commit: () => Promise<Result>) => Promise<Result>;
};

function refuse(code: string): never {
  throw new BotServiceError(code, 'The private Bot goal operation no longer matches its recorded authority.');
}
const same = (left: unknown, right: unknown) => botInputDigest(left) === botInputDigest(right);
const goalFor = (change: BotWorkGoalChange, ordinal: number): BotWorkGoal =>
  goalSchema.parse({ goalId: change.goalId, inputDigest: change.inputDigest, generation: ordinal });

export function createBotWorkGoalAuthority({ dataDir, withCurrentAccess }: Options) {
  const records = createBotAdapterState({ dataDir, name: 'work-goal-authority', schema: recordSchema });
  const keyFor = (target: BotWorkQueueTarget) => ({ sessionId: target.sessionId });
  const load = async (target: BotWorkQueueTarget) => {
    const record = await records.read(keyFor(target));
    if (record && !same(record.target, target)) refuse('BOT_WORK_GOAL_TARGET_CHANGED');
    return record;
  };
  const assertCurrent = (record: Record, goal: BotWorkGoal) => {
    const latest = record.changes.at(-1);
    if (!latest || !same(goalFor(latest, record.changes.length), goal)) refuse('BOT_WORK_GOAL_GENERATION_CHANGED');
  };
  const replay = (record: Record, attempt: BotWorkGoalAttempt): Exclude<BotWorkGoalClaim, { kind: 'claimed' }> | null => {
    const entry = record.attempts.find((entry) => entry.attempt.attemptId === attempt.attemptId);
    if (!entry) return null;
    if (!same(entry.attempt, attempt)) refuse('BOT_WORK_GOAL_ATTEMPT_CHANGED');
    switch (entry.state) {
      case 'pending': return { kind: 'pending' };
      case 'settled': return { kind: 'settled', outcome: entry.outcome };
      default: return entry satisfies never;
    }
  };
  const register = async (boundTarget: BotWorkQueueTarget, metadata: BotWorkGoalChange): Promise<BotWorkGoal> => {
    const target = targetSchema.parse(boundTarget);
    const change = changeSchema.parse(metadata);
    return records.own(keyFor(target), async () => {
      const record = await load(target);
      const index = record?.changes.findIndex((entry) => entry.changeId === change.changeId) ?? -1;
      if (record && index >= 0) {
        if (!same(record.changes[index], change)) refuse('BOT_WORK_GOAL_REGISTRATION_CHANGED');
        return goalFor(change, index + 1);
      }
      if (change.previousGeneration !== (record?.changes.length ?? null)) refuse('BOT_WORK_GOAL_GENERATION_CHANGED');
      const changes = [...(record?.changes ?? []), change];
      await records.write(keyFor(target), { version: 1, target, changes, attempts: record?.attempts ?? [] });
      return goalFor(change, changes.length);
    });
  };
  const claim = async (boundTarget: BotWorkQueueTarget, metadata: BotWorkGoalAttempt): Promise<BotWorkGoalClaim> => {
    const target = targetSchema.parse(boundTarget);
    const attempt = attemptSchema.parse(metadata);
    const previous = await records.own(keyFor(target), async () => {
      const record = await load(target);
      if (!record) refuse('BOT_WORK_GOAL_UNREGISTERED');
      const previous = replay(record, attempt);
      if (!previous) assertCurrent(record, attempt.goal);
      return previous;
    });
    if (previous) return previous;
    return withCurrentAccess(target, attempt, () => records.own(keyFor(target), async () => {
      const record = await load(target);
      if (!record) refuse('BOT_WORK_GOAL_UNREGISTERED');
      const previous = replay(record, attempt);
      if (previous) return previous;
      assertCurrent(record, attempt.goal);
      for (const entry of record.attempts) {
        if (entry.attempt.goal.generation !== attempt.goal.generation) continue;
        switch (entry.state) {
          case 'pending': return refuse('BOT_WORK_GOAL_ATTEMPT_UNRESOLVED');
          case 'settled':
            switch (entry.outcome.kind) {
              case 'uncertain': return refuse('BOT_WORK_GOAL_ATTEMPT_UNRESOLVED');
              case 'known-unsent':
              case 'submitted': break;
              default: entry.outcome satisfies never;
            }
            break;
          default: entry satisfies never;
        }
      }
      await records.write(keyFor(target), { ...record, attempts: [...record.attempts, { state: 'pending', attempt }] });
      return { kind: 'claimed' } as const;
    }));
  };
  const settle = async (boundTarget: BotWorkQueueTarget, metadata: {
    readonly attempt: BotWorkGoalAttempt; readonly outcome: BotWorkGoalOutcome;
  }): Promise<BotWorkGoalOutcome> => {
    const target = targetSchema.parse(boundTarget);
    const { attempt, outcome } = z.object({ attempt: attemptSchema, outcome: outcomeSchema }).strict().parse(metadata);
    return records.own(keyFor(target), async () => {
      const record = await load(target);
      if (!record) refuse('BOT_WORK_GOAL_UNREGISTERED');
      const previous = replay(record, attempt);
      if (!previous) refuse('BOT_WORK_GOAL_ATTEMPT_MISSING');
      switch (previous.kind) {
        case 'settled':
          if (!same(previous.outcome, outcome)) refuse('BOT_WORK_GOAL_SETTLEMENT_CHANGED');
          return previous.outcome;
        case 'pending': break;
        default: return previous satisfies never;
      }
      const unsentQueue = attempt.kind === 'queued' && outcome.kind === 'known-unsent';
      if (!unsentQueue) assertCurrent(record, attempt.goal);
      await records.write(keyFor(target), { ...record, attempts: record.attempts.map((entry) =>
        entry.attempt.attemptId === attempt.attemptId ? { state: 'settled', attempt, outcome } : entry) });
      return outcome;
    });
  };
  const current = (target: BotWorkQueueTarget) => records.own(keyFor(target), async () => {
    const record = await load(targetSchema.parse(target));
    const latest = record?.changes.at(-1);
    return record && latest ? goalFor(latest, record.changes.length) : null;
  });
  const readAttempts = (target: BotWorkQueueTarget) => records.own(keyFor(target), async () => (await load(target))?.attempts ?? []);
  return { register, claim, settle, current, readAttempts };
}
