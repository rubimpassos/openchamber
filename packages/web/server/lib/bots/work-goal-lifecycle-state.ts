import { z } from 'zod';
import { botWorkGoalSchema, botWorkGoalTargetSchema, botWorkGoalAttemptSchema } from './work-goal-authority.js';
import { opaqueId, text } from './services/contracts.js';
import { botInputDigest } from './effect-owner.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const timestamp = z.number().int().nonnegative();
const preparationSchema = z.object({
  objective: z.string().trim().min(1).max(100_000),
  tokenBudget: z.number().int().positive().nullable(),
  modelID: text,
}).strict().readonly();
const goalSchema = z.object({
  id: opaqueId, objective: z.string().max(5_000), objectiveFile: z.boolean(),
  status: z.enum(['active', 'paused', 'blocked', 'budgetLimited', 'complete']), tokenBudget: z.number().positive().nullable(),
  tokensUsed: z.number().nonnegative(), turnsUsed: z.number().int().nonnegative(),
  blockedStreak: z.number().int().nonnegative(), note: z.string(), statusReason: z.string(),
  lastAccountedMessageID: z.string(), createdAt: timestamp, updatedAt: timestamp,
  tokensBaseline: z.number().nonnegative().optional(), tokensCommitted: z.number().nonnegative().optional(),
  auditFailStreak: z.number().int().nonnegative().optional(),
  evaluationProviderID: z.string().optional(), evaluationModelID: z.string().optional(), driver: z.string().optional(),
}).strict().readonly();
const commandFields = { changeId: opaqueId, expected: botWorkGoalSchema.nullable() };
export const botWorkGoalCommandSchema = z.discriminatedUnion('action', [
  z.object({ ...commandFields, action: z.enum(['create', 'replace']), preparation: preparationSchema,
    queueOperationId: opaqueId.optional() }).strict().readonly(),
  z.object({ ...commandFields, action: z.enum(['pause', 'resume']) }).strict().readonly(),
]);
const fields = {
  changeId: opaqueId, requestDigest: digest,
  queueOperationId: opaqueId.optional(),
  action: z.enum(['create', 'replace', 'pause', 'resume']),
  expected: botWorkGoalSchema.nullable(), goalId: opaqueId, at: timestamp,
  preparation: preparationSchema, baseGoal: goalSchema.nullable(), objectiveKey: opaqueId,
  fitted: z.string().min(1).max(5_000).nullable(),
  generated: z.object({ attempt: botWorkGoalAttemptSchema, text: z.string().max(5_000),
    source: z.enum(['request', 'settings', 'config', 'session-model', 'session-provider-small', 'default']) }).strict().nullable(),
};
export const botWorkGoalLifecycleEntrySchema = z.discriminatedUnion('phase', [
  z.object({ ...fields, phase: z.literal('registering') }).strict().readonly(),
  z.object({ ...fields, phase: z.literal('preparing'), registration: botWorkGoalSchema }).strict().readonly(),
  z.object({ ...fields, phase: z.literal('applied'), registration: botWorkGoalSchema, goal: goalSchema.nullable() }).strict().readonly(),
]);
export const botWorkGoalLifecycleSchema = z.object({
  version: z.literal(1), target: botWorkGoalTargetSchema,
  changes: z.array(botWorkGoalLifecycleEntrySchema).min(1).max(256),
  runtime: z.object({ registration: botWorkGoalSchema, goal: goalSchema }).strict().readonly().optional(),
}).strict().refine((record) => {
  if (new Set(record.changes.map((change) => change.changeId)).size !== record.changes.length) return false;
  if (!record.changes.every((change, index) => {
    if ((change.expected?.generation ?? 0) !== index) return false;
    const previous = record.changes[index - 1];
    if (previous && (previous.phase === 'registering' || botInputDigest(previous.registration) !== botInputDigest(change.expected))) return false;
    if (change.generated && (change.phase === 'registering' || change.generated.attempt.kind !== 'fitting'
      || botInputDigest(change.generated.attempt.goal) !== botInputDigest(change.registration))) return false;
    switch (change.phase) {
      case 'registering': return true;
      case 'preparing': return change.registration.goalId === change.goalId && change.registration.generation === index + 1
        && change.registration.inputDigest === botInputDigest(change.preparation);
      case 'applied': return change.registration.goalId === change.goalId
        && change.registration.generation === index + 1 && change.registration.inputDigest === botInputDigest(change.preparation)
        && (change.goal === null ? change.action === 'pause' : change.goal.id === change.goalId
          && change.goal.status === (change.action === 'pause' ? 'paused' : 'active')
          && (!change.goal.objectiveFile || change.fitted !== null));
      default: return change satisfies never;
    }
  })) return false;
  if (!record.runtime) return true;
  const current = record.changes.at(-1);
  return current?.phase === 'applied' && current.goal !== null
    && botInputDigest(record.runtime.registration) === botInputDigest(current.registration)
    && record.runtime.goal.id === current.goalId
    && record.runtime.goal.objective === current.goal.objective
    && record.runtime.goal.objectiveFile === current.goal.objectiveFile
    && record.runtime.goal.tokenBudget === current.goal.tokenBudget
    && record.runtime.goal.createdAt === current.goal.createdAt;
}).readonly();

export type BotWorkGoalCommand = z.output<typeof botWorkGoalCommandSchema>;
export type BotWorkGoalLifecycleEntry = z.output<typeof botWorkGoalLifecycleEntrySchema>;
export type BotWorkGoalLifecycleRecord = z.output<typeof botWorkGoalLifecycleSchema>;
export { goalSchema as botWorkGoalPayloadSchema };
