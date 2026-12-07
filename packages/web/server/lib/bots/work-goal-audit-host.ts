import { z } from 'zod';
import { createSessionGoalRuntime, normalizeMaxAutoTurns } from '../session-goal/runtime.js';
import { GoalAuditRefusedError } from '../session-goal/audit-admission.js';
import type { createBotWorkGoalLifecycle } from './work-goal-lifecycle.js';
import type { BotWorkGoal } from './work-goal-authority.js';
import type { GlobalMessageStreamHub } from '../event-stream/global-hub.js';

type RuntimeOptions = Parameters<typeof createSessionGoalRuntime>[0];
type Options = {
  readonly goals: ReturnType<typeof createBotWorkGoalLifecycle>;
  readonly sessionId: string;
  readonly registration: BotWorkGoal;
  readonly events: Pick<GlobalMessageStreamHub, 'subscribeEvent'>;
  readonly timing?: Pick<RuntimeOptions, 'idleQuietMs' | 'kickoffQuietMs' | 'recheckMs'>;
};
const routingSchema = z.object({
  sessionID: z.string().optional(), directory: z.string().optional(),
  info: z.object({ id: z.string().optional(), directory: z.string().optional() }).optional(),
});
const relevant = new Set(['session.status', 'session.idle', 'session.updated']);

export async function createBotWorkGoalAuditHost({ goals, sessionId, registration, events, timing }: Options) {
  const bound = await goals.bindRuntime(sessionId, registration);
  const { target, policy } = bound;
  const runtime = createSessionGoalRuntime({
    ...timing,
    executionBackend: bound.executionBackend,
    readSessionMetadata: bound.readSessionMetadata,
    persistSessionGoal: bound.persistSessionGoal,
    getSmallModelService: bound.getSmallModelService,
    isEnabled: () => policy.sessionGoalEnabled !== false,
    getChecker: () => policy.sessionGoalChecker === 'classifier' ? 'classifier' : 'small-model',
    getMaxAutoTurns: () => normalizeMaxAutoTurns(policy.sessionGoalMaxAutoTurns),
    admitAudit: async (context) => {
      if (context.checker !== 'small-model') throw new GoalAuditRefusedError(context);
      await bound.assertAudit(context);
      return { kind: 'admitted' };
    },
    dispatchContinuation: bound.dispatchContinuation,
  });
  let stopped = false;
  const unsubscribe = events.subscribeEvent((event) => {
    if (stopped || event.origin !== 'space' || event.spaceId !== target.capture.spaceId
      || event.directory !== target.capture.directory && event.directory !== 'global') return;
    for (const payload of event.translated()) {
      if (!relevant.has(payload.type)) continue;
      const parsed = routingSchema.safeParse(payload.properties);
      if (!parsed.success) continue;
      const { sessionID, directory, info } = parsed.data;
      if (sessionID === undefined && info?.id === undefined
        || sessionID !== undefined && sessionID !== sessionId || info?.id !== undefined && info.id !== sessionId
        || directory !== undefined && directory !== target.capture.directory
        || info?.directory !== undefined && info.directory !== target.capture.directory) continue;
      runtime.processPayload(payload, target.capture.directory);
    }
  }, { spaces: true });
  return {
    mode: 'private' as const,
    recover: runtime.recoverActiveGoals,
    drain: runtime.drain,
    stop: () => { stopped = true; unsubscribe(); runtime.stop(); },
  };
}
