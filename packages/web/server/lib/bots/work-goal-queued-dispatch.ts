import { z } from 'zod';
import { botInputDigest } from './effect-owner.js';
import { refuseWorkGoal, sameWorkGoal, workGoalClient } from './work-goal-owner.js';
import type { BotWorkGoalOwner } from './work-goal-owner.js';
import type { BotWorkGoalAttempt, BotWorkGoalOutcome } from './work-goal-authority.js';
import type { BotSpaceFetchInit } from './isolated-transport.js';
import type { BotWorkQueueOptions } from './work-queue.js';

type QueuedAttempt = Extract<BotWorkGoalAttempt, { kind: 'queued' }>;
export type BotWorkQueuedDispatch = Parameters<NonNullable<BotWorkQueueOptions['dispatchNative']>>[0];

export const isBotWorkQueuedGoalDelivered = (owner: BotWorkGoalOwner, sessionId: string) =>
  owner.own(sessionId, async (scope, record) => {
    const operationId = owner.latest(record)?.queueOperationId;
    if (!operationId) return true;
    return (await owner.authority.readAttempts(scope.target)).some((entry) =>
      entry.attempt.kind === 'queued' && entry.attempt.operationId === operationId
      && entry.state === 'settled' && entry.outcome.kind === 'submitted');
  });

export async function dispatchBotWorkQueuedGoal(owner: BotWorkGoalOwner, input: BotWorkQueuedDispatch) {
  const { sessionId, operation, admissionId: operationId, isCurrent, target } = input;
  switch (operation) {
    case 'model':
    case 'agent':
    case 'synthetic': return undefined;
    case 'prompt':
    case 'command': break;
    default: return operation satisfies never;
  }
  if (!input.goal) return undefined;
  const captured = z.record(z.string(), z.json()).parse(input.payload);
  const messageId = `msg_${botInputDigest({ target, operationId })}`;
  const payload = operation === 'prompt' ? { ...captured, id: messageId } : captured;
  const prepared = await owner.own(sessionId, async (scope, record) => {
    if (!sameWorkGoal(scope.target, target)) refuseWorkGoal();
    const entry = owner.latest(record);
    if (entry?.queueOperationId !== operationId) refuseWorkGoal();
    if (entry.phase !== 'applied' || owner.currentGoal(record)?.status !== 'active') refuseWorkGoal();
    await owner.assertCurrent(record, entry.registration);
    const session = await workGoalClient(scope).session.get({ sessionID: sessionId });
    if (!session.model || session.model.providerID !== target.capture.providerID
      || session.model.id !== entry.preparation.modelID) refuseWorkGoal();
    const attempts = (await owner.authority.readAttempts(scope.target))
      .filter((item) => item.attempt.kind === 'queued' && item.attempt.operationId === operationId);
    const previous = attempts.at(-1);
    if (previous) {
      switch (previous.state) {
        case 'pending': return refuseWorkGoal('BOT_WORK_GOAL_ATTEMPT_UNRESOLVED');
        case 'settled':
          switch (previous.outcome.kind) {
            case 'submitted': return { receipt: previous.outcome.receipt };
            case 'uncertain': return refuseWorkGoal('BOT_WORK_GOAL_ATTEMPT_UNRESOLVED');
            case 'known-unsent': break;
            default: return previous.outcome satisfies never;
          }
          break;
        default: return previous satisfies never;
      }
    }
    const attempt: QueuedAttempt = {
      goal: entry.registration, kind: 'queued', operationId, operation,
      attemptId: botInputDigest({ target: scope.target, operationId, operation, ordinal: attempts.length }),
      inputDigest: botInputDigest({ payload, operation, model: session.model }),
      providerID: session.model.providerID, modelID: session.model.id,
    };
    return { attempt, model: session.model };
  });
  if ('receipt' in prepared) return {
    data: { ...prepared.receipt, sessionID: sessionId, type: 'user' },
  };
  const { attempt, model } = prepared;
  const claim = await owner.authority.claim(target, attempt);
  switch (claim.kind) {
    case 'claimed': break;
    case 'pending':
    case 'settled': return refuseWorkGoal('BOT_WORK_GOAL_ATTEMPT_UNRESOLVED');
    default: return claim satisfies never;
  }
  let dispatched = false;
  let acknowledged = false;
  try {
    return await owner.own(sessionId, async (scope, record) => {
      await owner.assertCurrent(record, attempt.goal);
      await owner.assertAttempt(scope, record, attempt);
      const entry = owner.latest(record);
      if (entry?.queueOperationId !== operationId || !isCurrent()) refuseWorkGoal();
      const session = await workGoalClient(scope).session.get({ sessionID: sessionId });
      if (!sameWorkGoal(session.model, model)) refuseWorkGoal();
      const init: BotSpaceFetchInit = { beforeDispatch: () => {
        if (!isCurrent()) refuseWorkGoal();
        dispatched = true;
      } };
      const response = await scope.fetchImpl(`http://space.invalid/api/session/${encodeURIComponent(sessionId)}/${operation}`, {
        ...init, method: 'POST', body: JSON.stringify(payload), signal: AbortSignal.timeout(10_000),
        headers: { 'content-type': 'application/json', 'x-opencode-directory': encodeURIComponent(target.capture.directory) },
      });
      let receipt: Extract<BotWorkGoalOutcome, { kind: 'submitted' }>['receipt'];
      switch (operation) {
        case 'prompt':
          receipt = z.object({ data: z.object({
            id: z.literal(messageId), sessionID: z.literal(sessionId), type: z.literal('user'),
          }) }).parse(await response.clone().json()).data;
          break;
        case 'command':
          if (response.status !== 204) z.json().parse(await response.clone().json());
          receipt = { id: input.operationId };
          break;
        default: return operation satisfies never;
      }
      acknowledged = true;
      await owner.authority.settle(target, { attempt, outcome: { kind: 'submitted', receipt: { id: receipt.id } } });
      return { data: receipt };
    });
  } catch (cause) {
    if (!acknowledged) await owner.authority.settle(target, { attempt, outcome: dispatched
      ? { kind: 'uncertain', code: 'BOT_WORK_GOAL_QUEUE_UNCERTAIN' }
      : { kind: 'known-unsent', code: 'BOT_WORK_GOAL_QUEUE_REFUSED' } });
    throw cause;
  }
}
