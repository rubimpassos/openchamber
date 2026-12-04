import { asNonEmptyString, isBoolean } from '../shared/guards.js';
import { OpenChamberControlError } from './error.js';
import type { ControlInput, PublicSessionStatus } from './contracts.js';
import type { ControlClient } from './opencode-client.js';
import type { ControlOptions, SessionActionResult } from './service.js';
import type { BotControlAdmission, SessionCreationOptions } from './bot-control.js';
import type { createOpenChamberSessionService } from '../openchamber-sessions/routes.js';
import type { createDispatchResultsRuntime } from '../dispatch-results/runtime.js';
import type { TextMessage } from './session-text-messages.js';

type Payload = Parameters<ReturnType<typeof createOpenChamberSessionService>['create']>[0];
export type IdleWaitInput = {
  readonly client: ControlClient; readonly sessionID: string; readonly directory: string;
  readonly timeoutMs: number; readonly requireActivity: boolean; readonly baselineMessageID?: string | undefined;
  readonly startedAt: number; readonly signal: AbortSignal | undefined;
};
type Options = {
  readonly sessionService: ReturnType<typeof createOpenChamberSessionService>;
  readonly dispatchResults: ReturnType<typeof createDispatchResultsRuntime> | null;
  readonly resolveSessionDirectory: (sessionId: string) => Promise<string | null>;
  readonly assertSingleScope: (input: ControlInput) => void;
  readonly getClient: (directory: string) => Promise<ControlClient>;
  readonly waitForIdle: (input: IdleWaitInput) => Promise<PublicSessionStatus>;
  readonly sessionMessages: (client: ControlClient, sessionId: string, role: string, limit: number) => Promise<TextMessage[]>;
  readonly normalizeWaitTimeoutMs: (value: ControlInput['timeout']) => number;
  readonly now: () => number;
};
type ActionContext = {
  readonly directory: ControlInput['directory'];
  readonly options: ControlOptions;
  readonly admission: BotControlAdmission | null;
};
const hasText = (value: unknown): value is string => Boolean(asNonEmptyString(value));
const RESULT_PENDING_NOTE = 'The session runs in the background. Its answer will be delivered to you automatically as a message when its turn ends, and you will continue from there; a session you run with ownWork keeps sending each later answer the same way until it is archived. Do not poll, sleep, or call session.messages to wait for it; carry on with other work or end your turn.';

export function createSessionActions(owners: Options) {
  const assertReturnResult = (action: string, input: ControlInput, parentSessionID: string | null) => {
    if (input.wait === true) throw new OpenChamberControlError('returnResult cannot be combined with wait', 400);
    if (!owners.dispatchResults) throw new OpenChamberControlError('Returning a session result is not available on this server', 503);
    if (!parentSessionID) throw new OpenChamberControlError('returnResult needs a calling session to deliver the result to', 400);
    if (!asNonEmptyString(input.prompt)) throw new OpenChamberControlError('returnResult requires prompt', 400);
    if (action === 'session.send' && asNonEmptyString(input.sessionId) === parentSessionID) {
      throw new OpenChamberControlError('returnResult cannot deliver a session\'s result to itself', 400);
    }
    return { dispatchResults: owners.dispatchResults, parentSessionID };
  };
  const scheduleResultDelivery = async (result: SessionActionResult, delivery: ReturnType<typeof assertReturnResult>, dispatchedAt: number) => {
    const { dispatchResults, parentSessionID } = delivery;
    if (result.promptDispatched !== true) {
      return { status: 'not-scheduled', reason: 'The prompt was not dispatched, so there is no result to return.' };
    }
    try {
      const registration: Parameters<typeof dispatchResults.register>[0] = {
        parentSessionId: parentSessionID, sessionId: result.sessionId, dispatchedAt,
      };
      if (result.baselineIdleRecordId !== undefined) registration.afterIdleId = result.baselineIdleRecordId;
      await dispatchResults.register(registration);
      return { status: 'pending', note: RESULT_PENDING_NOTE };
    } catch (error) {
      return { status: 'not-scheduled',
        reason: `The session runs, but its result will not be delivered: ${error instanceof Error ? error.message : String(error)}. Read it later with session.messages if the user asks.` };
    }
  };
  return async (action: string, input: ControlInput, context: ActionContext) => {
    const { contextSessionId, startedByExtension, signal } = context.options;
    for (const name of ['wait', 'returnResult', 'ownWork'] as const) {
      if (input[name] !== undefined && !isBoolean(input[name])) throw new OpenChamberControlError(`${name} must be a boolean`, 400);
    }
    if (input.timeout !== undefined && input.wait !== true) throw new OpenChamberControlError('timeout requires wait', 400);
    if (input.lastAssistant === true && input.wait !== true) throw new OpenChamberControlError('lastAssistant requires wait', 400);
    owners.assertSingleScope(input);
    if (input.pullRequest !== undefined && action !== 'session.create') throw new OpenChamberControlError('pullRequest applies only to session.create', 400);
    const sessionID = asNonEmptyString(input.sessionId);
    const parentSessionID = asNonEmptyString(contextSessionId);
    const ownWork = input.ownWork === true;
    if (ownWork && action !== 'session.create') throw new OpenChamberControlError('ownWork applies only to session.create', 400);
    if (ownWork && !parentSessionID) throw new OpenChamberControlError('ownWork needs a calling session to nest the new session under', 400);
    const returnResult = input.returnResult === true
      || (ownWork && input.returnResult === undefined && input.wait !== true && Boolean(owners.dispatchResults) && Boolean(asNonEmptyString(input.prompt)));
    const delivery = returnResult ? assertReturnResult(action, input, parentSessionID) : null;
    let directory = asNonEmptyString(input.directory) || (!input.projectId ? asNonEmptyString(context.directory) : null);
    const payload: NonNullable<Payload> = {};
    if (directory) payload.directory = directory;
    if (hasText(input.projectId)) payload.projectId = input.projectId.trim();
    for (const key of ['title', 'prompt', 'model', 'agent', 'variant', 'messageId'] as const) {
      if (hasText(input[key])) payload[key] = input[key].trim();
    }
    if (input.goal === true) payload.goal = true;
    if (input.goalTokenBudget !== undefined) payload.goalTokenBudget = input.goalTokenBudget;
    let worktree: { name?: string; branchName?: string; startRef?: string } | undefined;
    if (hasText(input.worktree)) worktree = { name: input.worktree.trim() };
    if (input.pullRequest !== undefined) {
      payload.pullRequest = input.pullRequest;
      worktree ??= {};
    }
    if (worktree) {
      if (hasText(input.branch)) worktree.branchName = input.branch.trim();
      if (hasText(input.startRef)) worktree.startRef = input.startRef.trim();
      payload.worktree = worktree;
    }
    if (isBoolean(input.setUpstream)) payload.setUpstream = input.setUpstream;
    if (parentSessionID && !(action === 'session.send' && sessionID === parentSessionID)) payload.promptedBySessionId = parentSessionID;
    const placedSend = action === 'session.send' ? context.admission?.placedSend : undefined;
    if (!placedSend && sessionID && action !== 'session.create' && !asNonEmptyString(input.directory) && !input.projectId) {
      const resolved = await owners.resolveSessionDirectory(sessionID);
      if (resolved) {
        directory = resolved;
        payload.directory = resolved;
      }
    }
    const startedAt = owners.now();
    let result: SessionActionResult;
    if (action === 'session.create') {
      const creation: SessionCreationOptions = { ...context.admission?.creation };
      if (startedByExtension) creation.startedByExtension = startedByExtension;
      if (ownWork) creation.operatorParentId = parentSessionID;
      result = await owners.sessionService.create(payload, ...(Object.keys(creation).length ? [creation] : []));
    } else {
      if (!sessionID) throw new OpenChamberControlError('sessionId is required', 400);
      result = placedSend ? await placedSend(payload)
        : action === 'session.send' ? await owners.sessionService.send(sessionID, payload) : await owners.sessionService.fork(sessionID, payload);
    }
    if (delivery) {
      const publicResult = { ...result, resultDelivery: await scheduleResultDelivery(result, delivery, startedAt) };
      delete publicResult.baselineAssistantMessageId;
      delete publicResult.baselineIdleRecordId;
      return publicResult;
    }
    if (input.wait !== true) {
      const publicResult = { ...result };
      delete publicResult.baselineAssistantMessageId;
      delete publicResult.baselineIdleRecordId;
      return publicResult;
    }
    const client = await owners.getClient(result.directory);
    const status = await owners.waitForIdle({
      client, sessionID: result.sessionId, directory: result.directory,
      timeoutMs: owners.normalizeWaitTimeoutMs(input.timeout), requireActivity: result.promptDispatched === true,
      baselineMessageID: result.baselineAssistantMessageId, startedAt, signal,
    });
    const publicResult: SessionActionResult & { sessionStatus: typeof status } = { ...result, sessionStatus: status };
    delete publicResult.baselineAssistantMessageId;
    delete publicResult.baselineIdleRecordId;
    if (input.lastAssistant === true) publicResult.lastAssistantMessage = (await owners.sessionMessages(client, result.sessionId, 'assistant', 1))[0] || null;
    return publicResult;
  };
}
