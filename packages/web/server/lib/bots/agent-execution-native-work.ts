import { isSessionNotFoundError } from '@opencode/client';
import { z } from 'zod';
import { createBotAdapterState } from './adapter-state.js';
import { createBotMainExecutionAccess } from './agent-execution-main.js';
import { selectBotExecutionSession } from './agent-execution-selection.js';
import type { createBotExecutionOwner } from './agent-execution-owner.js';
import { botBoundaryError } from '../agent-server/bot-service-contract.js';
import { botNativeWorkCreateSchema, botNativeWorkCreatedSchema } from '../agent-server/bot-service-native-work-contract.js';
import type { BotNativeWorkCreate, BotNativeWorkAdmit } from '../agent-server/bot-service-native-work-contract.js';
import { registeredTransferDirectorySchema, registeredTransferProject } from '../agent-server/registered-transfer-project.js';
import { isAgentPayloadAllowed } from '../agent-server/session-boundary.js';
import { createNativeSession } from '../openchamber-sessions/native-creation.js';
import { createPromptDispatch } from '../openchamber-sessions/prompt-dispatch.js';
import { splitModel } from '../openchamber-sessions/requested-model.js';
import { expandSnippets } from '../snippets/snippets.js';
import { scanPermissions } from '../suggested-tasks/runtime.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import type { CallOptions } from './agent-execution.types.js';
import type { BotServiceInput } from '../agent-server/bot-service-contract.js';
import { isString } from '../shared/guards.js';

const receiptSchema = z.object({
  input: botNativeWorkCreateSchema, directory: registeredTransferDirectorySchema,
  createdAt: z.number().int().nonnegative(), result: botNativeWorkCreatedSchema.optional(),
}).strict();
const infoSchema = z.object({
  id: z.string(), location: z.object({ directory: z.string() }), parentID: z.string().nullish(),
  time: z.object({ archived: z.number().nullish() }).optional(),
  metadata: z.object({ openchamber: z.object({
    kind: z.string().optional(), parentID: z.string().optional(), lead: z.object({ at: z.number() }),
    automation: z.object({ source: z.literal('bot'), role: z.literal('work'),
      botId: z.string(), projectId: z.string(), mainSessionId: z.string() }),
  }) }),
});
const refused = (): never => { throw botBoundaryError('BOT_WORK_SCOPE_MISMATCH', 409); };
const unsupported = (): never => { throw botBoundaryError('BOT_WORK_CONTROL_REFUSED', 501); };

export function createBotNativeWorkExecutionHandlers(owner: ReturnType<typeof createBotExecutionOwner>) {
  const { deps } = owner;
  const main = createBotMainExecutionAccess(owner);
  const receipts = createBotAdapterState({ dataDir: deps.dataDir, name: 'agent-native-work-executions', schema: receiptSchema });
  const permissions = [...scanPermissions(false),
    { action: 'openchamber', resource: '*', effect: 'allow' as const },
    { action: 'openchamber_render', resource: '*', effect: 'allow' as const },
    { action: 'question', resource: '*', effect: 'allow' as const }];
  const current = async (input: BotNativeWorkCreate, options: CallOptions) => {
    const { request, owner: identity } = input;
    options.signal?.throwIfAborted();
    if ((await main.read(request.main, options)).archived) throw botBoundaryError('BOT_MAIN_SESSION_ARCHIVED', 409);
    const project = await main.authorize({ ...request.main, projectId: request.parameters.projectId });
    if (digestMutationInput({ id: project.id, path: project.path }) !== input.projectRegistration) refused();
    const registered = await registeredTransferProject(project.path, deps.readSettings);
    if (registered.id !== request.parameters.projectId
      || !isAgentPayloadAllowed({ directory: registered.directory, sessionId: identity.sessionId })) refused();
    return registered.directory;
  };
  const verify = async (receipt: z.output<typeof receiptSchema>, options: CallOptions) => {
    const { input, directory } = receipt;
    const { request, owner: identity } = input;
    if (await current(input, options) !== directory) refused();
    const info = infoSchema.parse(await deps.clientFor(directory).session.get({ sessionID: identity.sessionId }, options));
    const { automation, lead, kind, parentID } = info.metadata.openchamber;
    if (info.id !== identity.sessionId || info.location.directory !== directory || info.parentID || kind || parentID
      || info.time?.archived || await deps.isSessionArchived?.(identity.sessionId)
      || automation.botId !== identity.botId || automation.projectId !== request.parameters.projectId
      || automation.mainSessionId !== request.sessionId || lead.at !== receipt.createdAt) refused();
  };
  return {
    'native-work-admit': async (input: BotNativeWorkAdmit, options: CallOptions = {}) => {
      return receipts.own({ sessionId: input.sessionId }, async () => {
        const receipt = await receipts.read({ sessionId: input.sessionId });
        if (!receipt?.result?.promptDispatched) throw botBoundaryError('BOT_WORK_RECEIPT_REQUIRED', 409);
        const { request, owner: identity } = receipt.input;
        if (identity.sessionId !== input.sessionId || identity.botId !== input.main.capture.botId
          || request.sessionId !== input.main.capture.session.sessionId
          || digestMutationInput(request.main) !== digestMutationInput(input.main)
          || request.parameters.projectId !== input.projectId || receipt.directory !== input.directory
          || receipt.input.projectRegistration !== input.projectRegistration
          || receipt.result.sessionId !== input.sessionId || receipt.result.projectId !== input.projectId
          || receipt.result.directory !== input.directory) refused();
        const setupProject = await main.authorize(input.main);
        if (digestMutationInput({ id: setupProject.id, path: setupProject.path }) !== input.setupProjectRegistration) refused();
        await verify(receipt, options);
        options.signal?.throwIfAborted();
        await deps.clientFor(receipt.directory).session.update({ sessionID: input.sessionId, permissions }, options);
        return { sessionId: input.sessionId, projectId: input.projectId, directory: receipt.directory };
      });
    },
    'native-work-create': async (input: BotNativeWorkCreate, options: CallOptions = {}) => {
      const { request, owner: identity } = input;
      const { parameters } = request;
      const callKey = { sessionId: request.sessionId, callId: request.callId };
      const workKey = { sessionId: identity.sessionId };
      return receipts.own(callKey, () => receipts.own(workKey, async () => {
        const directory = await current(input, options);
        const previous = await receipts.read(workKey);
        if (previous && (digestMutationInput(previous.input) !== digestMutationInput(input) || previous.directory !== directory)) refused();
        if (previous) {
          if (previous.result) return previous.result;
          throw botBoundaryError('BOT_WORK_CREATE_OUTCOME_UNKNOWN', 409, 'outcome-unknown');
        }
        if ((await receipts.list()).some((receipt) => receipt.input.request.sessionId === request.sessionId
          && receipt.input.request.callId === request.callId)) refused();
        const native = deps.clientFor(directory);
        try {
          await native.session.get({ sessionID: identity.sessionId }, options);
          return refused();
        } catch (error) {
          if (!isSessionNotFoundError(error) || error.sessionID !== identity.sessionId || !isString(error.message)) throw error;
        }
        const model = parameters.model === undefined ? undefined : splitModel(parameters.model);
        if (parameters.model !== undefined && !model) throw botBoundaryError('BOT_WORK_INPUT_INVALID', 400);
        const selectionRequest: BotServiceInput<'session-select'> = { projectId: parameters.projectId };
        if (model) selectionRequest.model = model;
        if (parameters.agent) selectionRequest.agent = parameters.agent;
        if (parameters.variant) selectionRequest.variant = parameters.variant;
        const { selection: selected } = await selectBotExecutionSession(deps, selectionRequest);
        const selection = { model: { providerID: selected.providerID, modelID: selected.modelID },
          agent: selected.agent, variant: selected.variant };
        const receipt = await receipts.write(workKey, { input, directory, createdAt: Date.now() });
        const initialMessageId = `msg_${identity.sessionId.slice(4)}`;
        const client = { ...native, session: { ...native.session,
          prompt: async (...args: Parameters<typeof native.session.prompt>) => {
            await verify(receipt, options);
            if (await deps.sessionKnowledgeRuntime.sync(identity.sessionId, directory, { includeMemorySaveRule: false }) !== true) {
              throw botBoundaryError('BOT_WORK_KNOWLEDGE_UNAVAILABLE', 503);
            }
            await verify(receipt, options);
            return native.session.prompt(args[0], options.signal === undefined ? undefined : { signal: options.signal });
          },
        } };
        try {
          const session: Parameters<typeof createNativeSession>[0]['session'] = {
            client, directory, permissions, model: selection.model,
            metadata: { openchamber: { lead: { at: receipt.createdAt },
              automation: { source: 'bot', role: 'work', botId: identity.botId,
                projectId: parameters.projectId, mainSessionId: request.sessionId } } },
          };
          if (parameters.title) {
            session.title = parameters.title.trim();
            session.titleByUser = true;
          }
          const { sessionId, dispatch } = await createNativeSession({
            session,
            allocation: { sessionId: identity.sessionId, beforeCreate: async () => {
              if (await current(input, options) !== directory) refused();
            } },
            selection,
            prompt: { prompt: parameters.prompt.trim(), projectId: parameters.projectId,
              promptedBySessionId: request.sessionId, initialMessageId,
              goalInput: { ok: true, enabled: false, tokenBudget: null } },
          }, {
            onCreated: () => {},
            onSessionCreated: async (created) => {
              if (created.sessionId !== identity.sessionId || created.directory !== directory) refused();
              await verify(receipt, options);
            },
            dispatchPrompt: (dispatchInput) => createPromptDispatch({
              select: async () => selection, expandPrompt: expandSnippets,
              getAdmission: () => async () => {
                await verify(receipt, options);
                await native.session.update({ sessionID: identity.sessionId, permissions }, options);
              },
              createGoal: unsupported, writeMetadata: unsupported,
            })({ ...dispatchInput, baseUrl: 'http://native.invalid', authHeaders: {} }),
          });
          const reply = { sessionId, projectId: parameters.projectId, directory,
            selection: selected, promptDispatched: dispatch.promptDispatched, dispatchedAsCommand: dispatch.dispatchedAsCommand };
          const result = botNativeWorkCreatedSchema.parse(dispatch.promptError ? { ...reply, promptError: dispatch.promptError } : reply);
          await receipts.write(workKey, { ...receipt, result });
          return result;
        } catch (cause) {
          throw Object.assign(botBoundaryError('BOT_WORK_CREATE_OUTCOME_UNKNOWN', 409, 'outcome-unknown'), { cause });
        }
      }));
    },
  };
}
