import { z } from 'zod';
import { createBotServiceCall } from '../agent-server/bot-service-call.js';
import { botMainCreateResultSchema } from '../agent-server/bot-service-main-inbox-contract.js';
import type { BotUpstream, CallOptions } from '../agent-server/bot-services.types.js';
import { createNativeSession } from '../openchamber-sessions/native-creation.js';
import { createPromptDispatch } from '../openchamber-sessions/prompt-dispatch.js';
import { createOpenCodeClient } from '../openchamber-sessions/opencode-client.js';
import { splitModel } from '../openchamber-sessions/requested-model.js';
import type { BotServiceInput } from '../agent-server/bot-service-contract.js';
import type { createDispatchResultsRuntime, DispatchRegistration } from '../dispatch-results/runtime.js';
import type { createBotWorkSessions } from './work-sessions.js';
import { BotServiceError } from './services/contracts.js';

type ResultOwner = Pick<ReturnType<typeof createDispatchResultsRuntime>, 'register'>;
type Admitted = Pick<Awaited<ReturnType<ReturnType<typeof createBotWorkSessions>['prepareSplitMainCreation']>>,
  'creation' | 'assertCurrent' | 'admitDispatch'>;
type Request = {
  readonly sessionId: string;
  readonly parameters: {
    readonly prompt: string; readonly title?: string | undefined; readonly model?: string | undefined;
    readonly agent?: string | undefined; readonly variant?: string | undefined; readonly ownWork?: boolean | undefined;
  };
};
const origin = 'http://space.invalid';
const unsupported = (): never => {
  throw new BotServiceError('BOT_WORK_CONTROL_REFUSED', 'Split work cannot configure goals or Auto.', 'refused', 501);
};
export async function registerSplitWorkResult(results: ResultOwner, entry: DispatchRegistration, dispatched: boolean):
Promise<z.output<typeof botMainCreateResultSchema>['resultDelivery']> {
  if (!dispatched) return { status: 'not-scheduled', reason: 'The prompt was not dispatched, so there is no result to return.' };
  try {
    await results.register(entry);
    return { status: 'pending',
      note: 'The session runs in the background. Its answer will be delivered automatically when its turn ends. Do not poll or wait.' };
  } catch (error) {
    return { status: 'not-scheduled',
      reason: `The session runs, but its result will not be delivered: ${error instanceof Error ? error.message : String(error)}. Read it later with session.messages if the user asks.` };
  }
}

export async function createSplitPlacedWork(owners: {
  readonly upstream: BotUpstream; readonly results: ResultOwner; readonly admitted: Admitted;
}, request: Request & { readonly projectId: string; readonly projectDirectory: string }, control: CallOptions) {
  const { admitted } = owners;
  const input = request.parameters;
  const model = input.model === undefined ? undefined : splitModel(input.model);
  if (input.model !== undefined && !model) {
    throw new BotServiceError('BOT_WORK_INPUT_INVALID', 'Use a provider/model reference.', 'refused', 400);
  }
  const selectionRequest: BotServiceInput<'session-select'> = { projectId: request.projectId };
  if (model) selectionRequest.model = model;
  if (input.agent !== undefined) selectionRequest.agent = input.agent;
  if (input.variant !== undefined) selectionRequest.variant = input.variant;
  const { selection: selected } = await createBotServiceCall(owners.upstream)('session-select', selectionRequest, control);
  control.signal?.throwIfAborted();
  if (model && selected.providerID !== model.providerID) {
    throw new BotServiceError('BOT_WORK_SCOPE_MISMATCH', 'Selection changed the requested provider.', 'refused', 409);
  }
  const selection = { model: { providerID: selected.providerID, modelID: selected.modelID },
    agent: selected.agent, variant: selected.variant };
  const { creation } = admitted;
  if (!creation.place) {
    throw new BotServiceError('BOT_WORK_PLACEMENT_UNAVAILABLE', 'Split work requires its recorded Space owner.', 'needs-you', 501);
  }
  const placed = await creation.place({ directory: request.projectDirectory, selection });
  const fetchImpl: typeof placed.fetchImpl = async (input, init) => {
    control.signal?.throwIfAborted();
    const { body, ...requestOptions } = init ?? {};
    const nativeRequest = new Request(input, body === undefined ? requestOptions : { ...requestOptions, body });
    if (nativeRequest.method === 'POST'
      && new URL(nativeRequest.url).pathname === `/api/session/${creation.allocation.sessionId}/prompt`) {
      await creation.onSessionCreated({ sessionId: creation.allocation.sessionId, directory: placed.directory });
    }
    await admitted.assertCurrent();
    control.signal?.throwIfAborted();
    return placed.fetchImpl(nativeRequest, { signal: control.signal
      ? AbortSignal.any([nativeRequest.signal, control.signal]) : nativeRequest.signal });
  };
  const client = createOpenCodeClient({ baseUrl: origin, directory: placed.directory, fetchImpl });
  const dispatchedAt = Date.now();
  const session: Parameters<typeof createNativeSession>[0]['session'] = {
    client, directory: placed.directory, permissions: creation.permissions, metadata: creation.metadata,
  };
  if (input.ownWork) session.operatorParentId = request.sessionId;
  if (input.title) {
    session.title = input.title.trim();
    session.titleByUser = true;
  }
  const { sessionId, dispatch } = await createNativeSession({
    session,
    allocation: creation.allocation, selection,
    prompt: { prompt: input.prompt.trim(), projectId: request.projectId, promptedBySessionId: request.sessionId,
      initialMessageId: placed.initialMessageId, goalInput: { ok: true, enabled: false, tokenBudget: null } },
  }, {
    onCreated: () => {},
    onSessionCreated: creation.onSessionCreated,
    dispatchPrompt: async (dispatchInput) => {
      const response = await fetchImpl(`${origin}/api/config/snippets/expand`, {
        method: 'POST', headers: { 'content-type': 'application/json',
          'x-opencode-directory': encodeURIComponent(placed.directory), 'x-opencode-directory-encoding': 'uri' },
        body: JSON.stringify({ text: dispatchInput.prompt }),
      });
      const expanded = z.object({ text: z.string() }).parse(await response.json());
      const dispatch = createPromptDispatch({
        select: async () => selection, expandPrompt: () => expanded.text,
        getAdmission: () => admitted.admitDispatch, createGoal: unsupported, writeMetadata: unsupported,
        sessionKnowledgeRuntime: { sync: async (sessionId, directory, responseStyleInstruction) => {
          const response = await fetchImpl(`${origin}/api/session-knowledge/sync`, {
            method: 'POST', headers: { 'content-type': 'application/json', 'x-opencode-directory': encodeURIComponent(directory) },
            body: JSON.stringify({ sessionId, directory, responseStyleInstruction }),
          });
          return z.object({ synced: z.boolean() }).parse(await response.json()).synced;
        } },
      });
      return dispatch({ ...dispatchInput, baseUrl: origin, authHeaders: {} });
    },
  });
  const resultDelivery = await registerSplitWorkResult(owners.results, { parentSessionId: request.sessionId,
    sessionId, dispatchedAt, afterIdleId: null }, dispatch.promptDispatched);
  const reply: z.input<typeof botMainCreateResultSchema> = {
    sessionId, directory: placed.directory, projectId: request.projectId,
    promptDispatched: dispatch.promptDispatched, dispatchedAsCommand: dispatch.dispatchedAsCommand,
    resultDelivery,
  };
  if (input.title) reply.title = input.title.trim();
  if (dispatch.model) reply.model = dispatch.model;
  if (dispatch.agent) reply.agent = dispatch.agent;
  if (dispatch.variant) reply.variant = dispatch.variant;
  if (dispatch.promptError) reply.promptError = dispatch.promptError;
  return botMainCreateResultSchema.parse(reply);
}
