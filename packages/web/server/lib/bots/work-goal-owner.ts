import { OpenCode, type SessionInfo } from '@opencode/client';
import { z } from 'zod';
import { createBotAdapterState } from './adapter-state.js';
import { botInputDigest } from './effect-owner.js';
import { BotServiceError } from './services/contracts.js';
import { createBotWorkGoalAuthority } from './work-goal-authority.js';
import { createBotWorkGoalInference } from './work-goal-inference.js';
import { botWorkGoalLifecycleSchema } from './work-goal-lifecycle-state.js';
import type { BotWorkGoalLifecycleEntry, BotWorkGoalLifecycleRecord, botWorkGoalPayloadSchema } from './work-goal-lifecycle-state.js';
import type { BotWorkGoal, BotWorkGoalAttempt } from './work-goal-authority.js';
import type { BotWorkSessionBinding, createBotWorkSessions } from './work-sessions.js';
import type { BotWorkQueueSpace, BotWorkQueueTarget } from './work-queue.js';

export type BotWorkGoalScope = { readonly target: BotWorkQueueTarget; readonly fetchImpl: BotWorkQueueSpace['fetchInCapturedSpace'] };
export type BotWorkGoalReadSource = {
  readonly sessionId: string; readonly spaceId: string; readonly directory: string;
};
export type BotWorkGoalReadAccess = Pick<Parameters<typeof createBotWorkSessions>[0], 'readBot' | 'listProjects'>;
export type BotWorkGoalProjectionFailureCode =
  | 'BOT_PROJECT_ACCESS_REQUIRED' | 'BOT_DEFINITION_REQUIRED' | 'BOT_WORK_GOAL_PROJECT_REGISTRATION_CHANGED'
  | 'BOT_WORK_GOAL_READ_SCOPE_MISMATCH' | 'BOT_WORK_GOAL_METADATA_INVALID' | 'BOT_WORK_GOAL_READ_UNAVAILABLE';
export type BotWorkGoalProjection<Value> =
  | { readonly kind: 'ordinary' }
  | { readonly kind: 'unavailable'; readonly code: BotWorkGoalProjectionFailureCode }
  | { readonly kind: 'projected'; readonly metadata: Value };
type Options = {
  readonly dataDir: string;
  readonly work: Pick<ReturnType<typeof createBotWorkSessions>, 'withGoalAdmission' | 'read'>;
  readonly onChanged?: ((sessionId: string) => void) | undefined;
};
type GoalState = BotWorkQueueTarget | BotWorkGoal | BotWorkGoalLifecycleEntry['preparation']
  | z.output<typeof botWorkGoalPayloadSchema> | SessionInfo['model'] | null | undefined;
export const sameWorkGoal = (left: GoalState, right: GoalState) => botInputDigest(left) === botInputDigest(right);
const settingsSchema = z.object({
  smallModelUseDefault: z.unknown().optional(), smallModelOverride: z.unknown().optional(), smallModelVariant: z.unknown().optional(),
});
export const workGoalObjectiveSchema = z.object({ content: z.string().min(1).max(5_000) });
export function refuseWorkGoal(code = 'BOT_WORK_GOAL_LIFECYCLE_CHANGED'): never {
  throw new BotServiceError(code, 'The private Bot goal lifecycle no longer matches its current owner.');
}
export const workGoalClient = (scope: BotWorkGoalScope) => OpenCode.make({
  baseUrl: 'http://space.invalid', headers: { 'x-opencode-directory': encodeURIComponent(scope.target.capture.directory) },
  fetch: scope.fetchImpl,
});
export const workGoalJson = async <Value>(scope: BotWorkGoalScope, route: string, parse: z.ZodType<Value>, init: RequestInit = {}): Promise<Value> => {
  const response = await scope.fetchImpl(`http://space.invalid${route}`, {
    ...init, headers: { 'content-type': 'application/json', 'x-opencode-directory': encodeURIComponent(scope.target.capture.directory) },
  });
  if (!response.ok) throw new BotServiceError('BOT_WORK_GOAL_SPACE_UNAVAILABLE', 'The captured goal storage request failed.');
  return parse.parse(await response.json());
};

export function createBotWorkGoalOwner({ dataDir, work, onChanged }: Options) {
  const records = createBotAdapterState({ dataDir, name: 'work-goal-lifecycle', schema: botWorkGoalLifecycleSchema });
  const ownState = <Result>(sessionId: string, operation: (record: BotWorkGoalLifecycleRecord | null) => Promise<Result>) =>
    records.own({ sessionId }, async () => operation(await records.read({ sessionId })));
  const within = <Result>(scope: BotWorkGoalScope, operation: (scope: BotWorkGoalScope, record: BotWorkGoalLifecycleRecord | null) => Promise<Result>) =>
    ownState(scope.target.sessionId, async (record) => {
      if (record && !sameWorkGoal(record.target, scope.target)) refuseWorkGoal();
      return operation(scope, record);
    });
  const own = <Result>(sessionId: string, operation: Parameters<typeof within<Result>>[1]) =>
    work.withGoalAdmission(sessionId, (scope) => within(scope, operation));
  const withProjection = async <Value>(source: BotWorkGoalReadSource, access: BotWorkGoalReadAccess,
    operation: (record: BotWorkGoalLifecycleRecord) => Value | Promise<Value>): Promise<BotWorkGoalProjection<Value>> => {
    try {
      return await ownState(source.sessionId, async (record): Promise<BotWorkGoalProjection<Value>> => {
        if (!record) return { kind: 'ordinary' };
        const { target } = record;
        const { capture } = target;
        if (target.sessionId !== source.sessionId || capture.spaceId !== source.spaceId || capture.directory !== source.directory) {
          refuseWorkGoal('BOT_WORK_GOAL_READ_SCOPE_MISMATCH');
        }
        const matchesBinding = (binding: BotWorkSessionBinding | null, sessionId: string) =>
          binding?.sessionId === sessionId && !binding.agent && binding.botId === capture.botId
          && binding.projectId === capture.projectId && binding.directory === capture.directory
          && binding.space?.spaceId === capture.spaceId && binding.space.rootSessionId === capture.rootSessionId
          && binding.space.hostDirectory === capture.hostDirectory;
        const binding = await work.read(source.sessionId);
        const root = source.sessionId === capture.rootSessionId ? binding : await work.read(capture.rootSessionId);
        if (!binding || !root || !matchesBinding(binding, source.sessionId) || !matchesBinding(root, capture.rootSessionId)
          || root.role !== 'work' || root.parentSessionId !== root.mainSessionId
          || binding.mainSessionId !== root.mainSessionId) refuseWorkGoal('BOT_WORK_GOAL_READ_SCOPE_MISMATCH');
        switch (binding.role) {
          case 'work':
            if (binding.sessionId !== root.sessionId) refuseWorkGoal('BOT_WORK_GOAL_READ_SCOPE_MISMATCH');
            break;
          case 'auxiliary':
            if (binding.parentSessionId !== root.sessionId) refuseWorkGoal('BOT_WORK_GOAL_READ_SCOPE_MISMATCH');
            break;
          default: return binding.role satisfies never;
        }
        let bot;
        try { bot = await access.readBot(capture.botId); }
        catch (cause) {
          if (cause instanceof BotServiceError && cause.code === 'BOT_DEFINITION_REQUIRED') {
            return { kind: 'unavailable', code: 'BOT_DEFINITION_REQUIRED' };
          }
          throw cause;
        }
        if (bot.id !== capture.botId) refuseWorkGoal('BOT_WORK_GOAL_READ_SCOPE_MISMATCH');
        if (!bot.enabled || !Object.hasOwn(bot.projects, capture.projectId)) {
          return { kind: 'unavailable', code: 'BOT_PROJECT_ACCESS_REQUIRED' };
        }
        const projects = (await access.listProjects()).filter((project) => project.id === capture.projectId);
        if (projects.length !== 1 || projects[0]?.path !== capture.hostDirectory) {
          return { kind: 'unavailable', code: 'BOT_WORK_GOAL_PROJECT_REGISTRATION_CHANGED' };
        }
        return { kind: 'projected', metadata: await operation(record) };
      });
    } catch (cause) {
      const code = cause instanceof BotServiceError
        && (cause.code === 'BOT_WORK_GOAL_READ_SCOPE_MISMATCH' || cause.code === 'BOT_WORK_GOAL_METADATA_INVALID')
        ? cause.code : 'BOT_WORK_GOAL_READ_UNAVAILABLE';
      return { kind: 'unavailable', code };
    }
  };
  const latest = (record: BotWorkGoalLifecycleRecord | null) => record?.changes.at(-1) ?? null;
  const changed = (sessionId: string) => onChanged?.(sessionId);
  const save = async (record: BotWorkGoalLifecycleRecord, entry: BotWorkGoalLifecycleEntry) => {
    await records.write({ sessionId: record.target.sessionId }, { ...record, changes: [...record.changes.slice(0, -1), entry] });
    if (entry.phase === 'applied') changed(record.target.sessionId);
  };
  const matches = (entry: BotWorkGoalLifecycleEntry | null, registration: BotWorkGoal) =>
    entry !== null && entry.phase !== 'registering' && sameWorkGoal(entry.registration, registration);
  const currentGoal = (record: BotWorkGoalLifecycleRecord | null) => {
    const entry = latest(record);
    return entry?.phase === 'applied' ? record?.runtime?.goal ?? entry.goal : null;
  };
  const eligible = (record: BotWorkGoalLifecycleRecord | null, kind: BotWorkGoalAttempt['kind']) => {
    const entry = latest(record);
    switch (kind) {
      case 'fitting': return entry?.phase === 'preparing' && entry.action !== 'pause';
      case 'audit':
      case 'audit-fallback':
      case 'continuation': return currentGoal(record)?.status === 'active';
      case 'queued': return currentGoal(record)?.status === 'active' && !!entry?.queueOperationId;
      default: return kind satisfies never;
    }
  };
  const assertAttempt = async (scope: BotWorkGoalScope, record: BotWorkGoalLifecycleRecord | null, attempt: BotWorkGoalAttempt) => {
    if (!matches(latest(record), attempt.goal) || !eligible(record, attempt.kind)
      || attempt.providerID !== scope.target.capture.providerID) refuseWorkGoal();
    const models = (await workGoalClient(scope).model.list()).data;
    if (!models.some((model) => model.providerID === attempt.providerID
      && model.id === attempt.modelID && model.enabled !== false)) refuseWorkGoal('BOT_WORK_GOAL_MODEL_UNAVAILABLE');
  };
  const authority = createBotWorkGoalAuthority({ dataDir, withCurrentAccess: (target, attempt, commit) =>
    own(target.sessionId, async (scope, record) => {
      if (!sameWorkGoal(scope.target, target)) refuseWorkGoal();
      await assertAttempt(scope, record, attempt);
      return commit();
    }) });
  const assertCurrent = async (record: BotWorkGoalLifecycleRecord | null, expected: BotWorkGoal) => {
    if (!record || !matches(latest(record), expected) || !sameWorkGoal(await authority.current(record.target), expected)) refuseWorkGoal();
    return record;
  };
  const inference = async (sessionId: string, operation: {
    readonly registration: BotWorkGoal; readonly requestId: string; readonly kind: 'fitting' | 'audit' | 'audit-fallback';
  }, onReturned?: Parameters<typeof createBotWorkGoalInference>[0]['onReturned']) => {
    const { scope, settings } = await own(sessionId, async (scope, record) => {
      await assertCurrent(record, operation.registration);
      if (!eligible(record, operation.kind)) refuseWorkGoal();
      return { scope, settings: await workGoalJson(scope, '/api/config/settings', settingsSchema) };
    });
    const client = workGoalClient(scope);
    const options: Parameters<typeof createBotWorkGoalInference>[0] = {
      operation: { target: scope.target, goal: operation.registration, requestId: operation.requestId, kind: operation.kind },
      authority, backend: { client, readSettings: () => settings, readModelInfos: async () => (await client.model.list()).data },
      readCurrent: () => own(sessionId, async (current, record) => {
        await assertCurrent(record, operation.registration);
        return eligible(record, operation.kind) ? { target: current.target, goal: operation.registration } : null;
      }),
    };
    return createBotWorkGoalInference(onReturned ? { ...options, onReturned } : options);
  };
  const readSessionMetadata = (sessionId: string, expected?: BotWorkGoal) => own(sessionId, async (_scope, record) => {
    if (expected) await assertCurrent(record, expected);
    const entry = latest(record);
    return entry?.phase === 'applied' ? { openchamber: { goal: currentGoal(record) } } : null;
  });
  const readObjective = (sessionId: string, expected?: BotWorkGoal) => own(sessionId, async (scope, record) => {
    if (expected) await assertCurrent(record, expected);
    const entry = latest(record);
    const goal = currentGoal(record);
    if (entry?.phase !== 'applied' || !goal) return null;
    if (!goal.objectiveFile) return goal.objective;
    const result = await workGoalJson(scope, `/api/goals/objective/${entry.objectiveKey}`, workGoalObjectiveSchema);
    if (result.content !== entry.fitted) refuseWorkGoal('BOT_WORK_GOAL_OBJECTIVE_CHANGED');
    return result.content;
  });
  return { records, own, ownState, within, withProjection, withAdmission: work.withGoalAdmission, changed, latest, save, currentGoal,
    authority, assertCurrent, assertAttempt, inference, readSessionMetadata, readObjective };
}
export type BotWorkGoalOwner = ReturnType<typeof createBotWorkGoalOwner>;
