import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { BotServiceError } from './services/contracts.js';
import { refuseWorkGoal, sameWorkGoal, workGoalClient } from './work-goal-owner.js';
import type { BotWorkGoalOwner, BotWorkGoalScope } from './work-goal-owner.js';
import type { BotWorkQueueTarget } from './work-queue.js';
import type { BotWorkGoal } from './work-goal-authority.js';
import type { BotWorkGoalCommand, BotWorkGoalLifecycleRecord, BotWorkGoalLifecycleEntry } from './work-goal-lifecycle-state.js';
import type { BotSpaceFetchInit } from './isolated-transport.js';

type Applied = Extract<BotWorkGoalLifecycleEntry, { phase: 'applied' }>;
export type BotWorkGoalControl = {
  readonly target: BotWorkQueueTarget;
  readonly registration: BotWorkGoal;
  readonly action: 'pause' | 'resume' | 'stop';
  readonly resume?: boolean | undefined;
  readonly changeId: string;
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
};

const metadataSchema = z.record(z.string(), z.json());
const projectMetadata = (owner: BotWorkGoalOwner, record: BotWorkGoalLifecycleRecord, raw: unknown) => {
  try {
    const metadata = metadataSchema.parse(raw ?? {});
    const namespace = metadata.openchamber === undefined ? {} : metadataSchema.parse(metadata.openchamber);
    const goal = z.json().parse(owner.currentGoal(record));
    return { ...metadata, openchamber: { ...namespace, goal } };
  } catch (cause) {
    if (cause instanceof z.ZodError) throw new BotServiceError('BOT_WORK_GOAL_METADATA_INVALID', 'The captured session metadata is unavailable.', 'needs-you', 502);
    throw cause;
  }
};
const readProjected = async (owner: BotWorkGoalOwner, scope: BotWorkGoalScope, record: BotWorkGoalLifecycleRecord | null) => {
  if (!record) refuseWorkGoal();
  const sessionId = scope.target.sessionId;
  const session = await workGoalClient(scope).session.get({ sessionID: sessionId });
  if (session.id !== sessionId || session.location.directory !== scope.target.capture.directory) refuseWorkGoal();
  return { ...session, metadata: projectMetadata(owner, record, session.metadata) };
};

export const projectBotWorkGoal = (
  owner: BotWorkGoalOwner,
  target: BotWorkQueueTarget,
  publish?: (session: Awaited<ReturnType<typeof readProjected>>) => void,
) => owner.own(target.sessionId, async (scope, record) => {
  if (!sameWorkGoal(scope.target, target)) refuseWorkGoal();
  const session = await readProjected(owner, scope, record);
  publish?.(session);
  return session;
});

export const projectBotWorkGoalMetadata = (owner: BotWorkGoalOwner, target: BotWorkQueueTarget, metadata: unknown) =>
  owner.own(target.sessionId, async (scope, record) => {
    if (!record || !sameWorkGoal(scope.target, target)) refuseWorkGoal();
    return projectMetadata(owner, record, metadata);
  });

export const patchBotWorkGoalMetadata = (owner: BotWorkGoalOwner, input: {
  readonly target: BotWorkQueueTarget; readonly patch: unknown; readonly expected?: unknown;
}) =>
  owner.own(input.target.sessionId, async (scope, record) => {
    const { target, patch, expected } = input;
    if (!record || !sameWorkGoal(scope.target, target)) refuseWorkGoal();
    let rawExpected: z.output<typeof metadataSchema> | undefined;
    if (expected !== undefined) {
      const session = await workGoalClient(scope).session.get({ sessionID: target.sessionId });
      if (session.id !== target.sessionId || session.location.directory !== target.capture.directory) refuseWorkGoal();
      const metadata = projectMetadata(owner, record, session.metadata);
      if (!isDeepStrictEqual(metadata, expected)) return { metadata, conflict: true };
      rawExpected = metadataSchema.parse(session.metadata ?? {});
    }
    const suffix = expected === undefined ? 'metadata' : 'metadata/compare-and-set';
    const response = await scope.fetchImpl(`http://space.invalid/api/openchamber/sessions/${encodeURIComponent(target.sessionId)}/${suffix}`, {
      method: 'POST', body: JSON.stringify({ patch, expected: rawExpected, directory: target.capture.directory }),
      headers: { 'content-type': 'application/json', 'x-opencode-directory': encodeURIComponent(target.capture.directory) },
    });
    const body = z.object({ metadata: metadataSchema, conflict: z.boolean().optional() }).parse(await response.json());
    if (expected !== undefined && body.conflict === undefined) refuseWorkGoal('BOT_WORK_GOAL_METADATA_INVALID');
    const result = { metadata: projectMetadata(owner, record, body.metadata) };
    return expected !== undefined ? { ...result, conflict: body.conflict } : result;
  });

export const controlBotWorkGoal = (
  owner: BotWorkGoalOwner,
  input: BotWorkGoalControl,
  transition: (scope: BotWorkGoalScope, command: BotWorkGoalCommand) => Promise<Applied>,
) => owner.withAdmission(input.target.sessionId, async (scope) => {
  input.signal.throwIfAborted();
  if (!input.isCurrent() || !sameWorkGoal(scope.target, input.target)) refuseWorkGoal();
  const selected = await owner.within(scope, async (_scope, record) => {
    const current = await owner.assertCurrent(record, input.registration);
    const entry = owner.latest(current);
    const goal = owner.currentGoal(current);
    if (entry?.phase !== 'applied' || !goal) refuseWorkGoal('BOT_WORK_GOAL_CONTROL_UNAVAILABLE');
    return goal;
  });
  let registration = input.registration;
  input.signal.throwIfAborted();
  let action: 'pause' | 'resume' | null;
  switch (input.action) {
    case 'pause': action = 'pause'; break;
    case 'resume': action = 'resume'; break;
    case 'stop': action = !input.resume && selected.status === 'active' ? 'pause' : null; break;
    default: return input.action satisfies never;
  }
  if (action) {
    const applied = await transition(scope, {
      action,
      changeId: input.changeId, expected: input.registration,
    });
    registration = applied.registration;
  }
  return owner.within(scope, async (_scope, record) => {
    await owner.assertCurrent(record, registration);
    if (!input.isCurrent()) refuseWorkGoal();
    let interrupted = false;
    if (input.action === 'stop') {
      if (input.resume) {
        const session = await workGoalClient(scope).session.get({ sessionID: input.target.sessionId }, { signal: input.signal });
        const models = (await workGoalClient(scope).model.list(undefined, { signal: input.signal })).data;
        const selectedModel = session.model;
        if (!selectedModel || selectedModel.providerID !== scope.target.capture.providerID || !models.some((model) =>
          model.providerID === selectedModel.providerID && model.id === selectedModel.id && model.enabled !== false)) refuseWorkGoal('BOT_WORK_GOAL_MODEL_UNAVAILABLE');
      }
      const client = workGoalClient({ ...scope, fetchImpl: (request, init) => {
        const options: BotSpaceFetchInit = { ...init, beforeDispatch: () => {
          input.signal.throwIfAborted();
          if (!input.isCurrent()) refuseWorkGoal();
        } };
        return scope.fetchImpl(request, options);
      } });
      interrupted = (await client.session.interrupt({ sessionID: input.target.sessionId, resume: input.resume }, { signal: input.signal })).interrupted;
    }
    const session = await readProjected(owner, scope, record);
    input.signal.throwIfAborted();
    return { session, registration, interrupted };
  });
});
