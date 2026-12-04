import { z } from 'zod';
import { createGoalPersistence } from '../session-goal/interruption.js';
import { GoalAuditRefusedError } from '../session-goal/audit-admission.js';
import { botInputDigest } from './effect-owner.js';
import { BotServiceError } from './services/contracts.js';
import { botWorkGoalPayloadSchema } from './work-goal-lifecycle-state.js';
import { refuseWorkGoal, sameWorkGoal, workGoalClient, workGoalJson } from './work-goal-owner.js';
import type { BotWorkGoalOwner } from './work-goal-owner.js';
import type { BotWorkGoal, BotWorkGoalAttempt } from './work-goal-authority.js';
import type { GoalAuditContext } from '../session-goal/audit-admission.js';
import type { GoalContinuationDispatch } from '../session-goal/runtime.js';
import type { PersistSessionGoal } from '../session-goal/interruption.js';
import type { BotWorkGoalLifecycleRecord } from './work-goal-lifecycle-state.js';
import type { MetadataDecider } from '../openchamber-sessions/session-metadata-store.js';
import type { BotSpaceFetchInit } from './isolated-transport.js';

const policySchema = z.object({
  sessionGoalEnabled: z.boolean().optional(),
  sessionGoalChecker: z.enum(['classifier', 'small-model']).optional(),
  sessionGoalMaxAutoTurns: z.number().optional(),
});
const metadataSchema = z.object({ openchamber: z.object({ goal: botWorkGoalPayloadSchema.unwrap().partial() }).strict() }).strict();
type Binding = { readonly sessionId: string; readonly expected: BotWorkGoal };

export async function bindBotWorkGoalRuntime(owner: BotWorkGoalOwner, { sessionId, expected }: Binding) {
  const captured = await owner.own(sessionId, async (scope, record) => {
    await owner.assertCurrent(record, expected);
    if (!owner.currentGoal(record)) refuseWorkGoal();
    return { target: scope.target, policy: await workGoalJson(scope, '/api/config/settings', policySchema) };
  });
  const { target } = captured;
  const scopeMatches = (id: string, directory = target.capture.directory) =>
    id === sessionId && directory === target.capture.directory;
  const update = (id: string, decide: MetadataDecider, { directory, cleanup = false }: { directory: string; cleanup?: boolean }) => {
    const commit = async (record: BotWorkGoalLifecycleRecord | null) => {
      if (!scopeMatches(id, directory) || !sameWorkGoal(record?.target, target)) refuseWorkGoal();
      let current;
      try { current = await owner.assertCurrent(record, expected); }
      catch (cause) {
        if (cause instanceof BotServiceError && cause.code === 'BOT_WORK_GOAL_LIFECYCLE_CHANGED') return { changed: false };
        throw cause;
      }
      const goal = owner.currentGoal(current);
      if (!goal) return { changed: false };
      const metadata = { openchamber: { goal } };
      const patch = decide(metadata);
      if (!patch) return { changed: false };
      const next = botWorkGoalPayloadSchema.parse({ ...goal, ...metadataSchema.parse(patch).openchamber.goal });
      if (sameWorkGoal(goal, next)) return { changed: false };
      if (cleanup) {
        const normalized = { tokensBaseline: 0, tokensCommitted: 0, auditFailStreak: 0,
          evaluationProviderID: '', evaluationModelID: '', driver: '', ...goal };
        const refund = next.turnsUsed === goal.turnsUsed - 1
          && sameWorkGoal(next, { ...normalized, turnsUsed: next.turnsUsed, updatedAt: next.updatedAt });
        const pause = goal.status === 'active' && next.status === 'paused'
          && sameWorkGoal(next, { ...normalized, status: next.status, statusReason: next.statusReason, updatedAt: next.updatedAt });
        if (!refund && !pause) refuseWorkGoal();
      }
      await owner.records.write({ sessionId }, { ...current, runtime: { registration: expected, goal: next } });
      owner.changed(sessionId);
      return { changed: true };
    };
    return cleanup ? owner.ownState(sessionId, commit) : owner.own(sessionId, async (scope, record) => {
      if (!sameWorkGoal(scope.target, target)) refuseWorkGoal();
      return commit(record);
    });
  };
  const persistence = (cleanup: boolean) => createGoalPersistence(async (id, patch, options) => {
    if (!(await update(id, () => patch, { ...options, cleanup })).changed) refuseWorkGoal();
  }, (id, decide, options) => update(id, decide, { ...options, cleanup }));
  const ordinaryPersistence = persistence(false);
  const cleanupPersistence = persistence(true);
  const persistSessionGoal: PersistSessionGoal = (id, directory, goal, canWrite) =>
    ('update' in goal ? cleanupPersistence : ordinaryPersistence)(id, directory, goal, canWrite);
  const assertAudit = async (context: GoalAuditContext) => {
    try {
      await owner.own(sessionId, async (scope, record) => {
        await owner.assertCurrent(record, expected);
        const entry = owner.latest(record);
        const goal = owner.currentGoal(record);
        if (!sameWorkGoal(scope.target, target) || !scopeMatches(context.sessionId, context.directory)
          || entry?.phase !== 'applied' || goal?.status !== 'active' || context.goal.id !== goal.id
          || context.goal.objective !== (goal.objectiveFile ? entry.fitted : goal.objective)) refuseWorkGoal();
      });
    } catch (cause) { throw new GoalAuditRefusedError(context, { cause }); }
  };
  const fetchImpl = async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input);
    const headers = new Headers(init.headers);
    const directory = url.searchParams.get('directory') ?? url.searchParams.get('location[directory]');
    const headerDirectory = headers.get('x-opencode-directory');
    if ((init.method ?? 'GET') !== 'GET' || directory !== null && directory !== target.capture.directory
      || headerDirectory !== null && decodeURIComponent(headerDirectory) !== target.capture.directory) refuseWorkGoal();
    url.searchParams.delete('directory');
    url.searchParams.set('location[directory]', target.capture.directory);
    headers.set('x-opencode-directory', encodeURIComponent(target.capture.directory));
    const scope = await owner.own(sessionId, async (scope, record) => {
      await owner.assertCurrent(record, expected);
      if (!sameWorkGoal(scope.target, target)) refuseWorkGoal();
      return scope;
    });
    return scope.fetchImpl(url, { ...init, headers });
  };
  const dispatchContinuation: GoalContinuationDispatch = async (continuation) => {
    const { goal, text, isCurrent } = continuation;
    let claimed: BotWorkGoalAttempt | null = null;
    let dispatched = false;
    let acknowledged = false;
    const assertReservation = async (record: BotWorkGoalLifecycleRecord | null) => {
      await owner.assertCurrent(record, expected);
      const current = owner.currentGoal(record);
      const entry = owner.latest(record);
      if (!isCurrent() || !scopeMatches(continuation.sessionId, continuation.directory)
        || entry?.phase !== 'applied' || current?.status !== 'active' || current.driver
        || current.id !== goal.id || current.turnsUsed !== goal.turnsUsed || goal.turnsUsed < 1
        || current.lastAccountedMessageID !== goal.lastAccountedMessageID || current.updatedAt !== goal.updatedAt
        || goal.objective !== (current.objectiveFile ? entry.fitted : current.objective)) refuseWorkGoal();
    };
    try {
      const prepared = await owner.own(sessionId, async (scope, record) => {
        await assertReservation(record);
        if (!sameWorkGoal(scope.target, target)) refuseWorkGoal();
        const session = await workGoalClient(scope).session.get({ sessionID: sessionId });
        if (session.id !== sessionId || session.location.directory !== target.capture.directory
          || !session.model || session.model.providerID !== target.capture.providerID) refuseWorkGoal();
        const attempt: BotWorkGoalAttempt = {
          goal: expected, kind: 'continuation', reservedTurn: goal.turnsUsed,
          attemptId: botInputDigest({ target, registration: expected, turn: goal.turnsUsed, tail: goal.lastAccountedMessageID }),
          inputDigest: botInputDigest({ target, registration: expected, goal, text, model: session.model }),
          providerID: session.model.providerID, modelID: session.model.id,
        };
        return { attempt, model: session.model };
      });
      const claim = await owner.authority.claim(target, prepared.attempt);
      switch (claim.kind) {
        case 'pending':
        case 'settled': return;
        case 'claimed': claimed = prepared.attempt; break;
        default: claim satisfies never;
      }
      const attempt = prepared.attempt;
      await owner.own(sessionId, async (scope, record) => {
        await assertReservation(record);
        await owner.assertAttempt(scope, record, attempt);
        const session = await workGoalClient(scope).session.get({ sessionID: sessionId });
        if (!sameWorkGoal(scope.target, target) || !sameWorkGoal(session.model, prepared.model)) refuseWorkGoal();
        const client = workGoalClient({ ...scope, fetchImpl: (input, init) => {
          const options: BotSpaceFetchInit = { ...init, beforeDispatch: () => {
            if (!isCurrent()) refuseWorkGoal();
            dispatched = true;
          } };
          return scope.fetchImpl(input, options);
        } });
        const id = `msg_${attempt.attemptId}`;
        const sent = z.object({ id: z.literal(id), sessionID: z.literal(sessionId), type: z.literal('user') })
          .parse(await client.session.prompt({ sessionID: sessionId, id, text }, {
            signal: AbortSignal.any([continuation.signal, AbortSignal.timeout(10_000)]),
          }));
        acknowledged = true;
        await owner.authority.settle(target, { attempt, outcome: { kind: 'submitted', receipt: { id: sent.id } } });
      });
    } catch (cause) {
      if (claimed && !dispatched) {
        try {
          await owner.authority.settle(target, { attempt: claimed, outcome: { kind: 'known-unsent', code: 'BOT_WORK_GOAL_CONTINUATION_REFUSED' } });
        } catch (error) {
          if (!(error instanceof BotServiceError && error.code === 'BOT_WORK_GOAL_GENERATION_CHANGED')) throw error;
        }
      }
      if (dispatched) {
        if (claimed && !acknowledged) await owner.authority.settle(target, {
          attempt: claimed, outcome: { kind: 'uncertain', code: 'BOT_WORK_GOAL_CONTINUATION_UNCERTAIN' },
        });
        throw cause;
      }
      if (cause instanceof BotServiceError && cause.code === 'BOT_WORK_GOAL_ATTEMPT_CHANGED') throw cause;
      return { kind: 'known-unsent' };
    }
  };
  return {
    target, registration: expected, policy: captured.policy, persistSessionGoal, assertAudit, dispatchContinuation,
    readSessionMetadata: (id: string) => {
      if (!scopeMatches(id)) refuseWorkGoal();
      return owner.readSessionMetadata(sessionId, expected);
    },
    executionBackend: {
      buildOpenCodeUrl: (route: string) => `http://space.invalid${route}`,
      getOpenCodeAuthHeaders: () => ({ 'x-opencode-directory': encodeURIComponent(target.capture.directory) }),
      fetchImpl,
      readObjective: (id: string) => {
        if (!scopeMatches(id)) refuseWorkGoal();
        return owner.readObjective(sessionId, expected);
      },
      listRecoverySessions: async () => {
        const metadata = await owner.readSessionMetadata(sessionId, expected);
        return metadata?.openchamber.goal?.status === 'active'
          ? [{ sessionId, directory: target.capture.directory, metadata }] : [];
      },
    },
    getSmallModelService: async (context: GoalAuditContext) => {
      await assertAudit(context);
      try {
        return await owner.inference(sessionId, {
          registration: expected, kind: 'audit',
          requestId: botInputDigest({ registration: expected, objective: context.goal.objective, assistantMessageID: context.assistantMessageID }),
        });
      } catch (cause) { throw new GoalAuditRefusedError(context, { cause }); }
    },
  };
}
