import { z } from 'zod';
import { createBotAdapterState } from './adapter-state.js';
import { OpenChamberControlError } from '../openchamber-control/error.js';
import type { AdmitBotControl, BotControlAdmission } from '../openchamber-control/bot-control.js';
import type { SessionDispatchAdmission } from '../openchamber-sessions/dispatch-admission.js';
import type { SessionClient } from '../openchamber-sessions/opencode-client-contract.js';
import { createOpenCodeClient } from '../openchamber-sessions/opencode-client.js';
import { isAutoModel } from '../routing/defaults.js';
import { describeBotPurpose, KNOWLEDGE_ENTRY_KEYS } from '../session-knowledge/runtime.js';
import { BOT_WORK_GUIDANCE } from '../session-lead/bot-guidance.js';
import type { BotDefinition } from './config.js';
import type { createBotWorkSpacePlacement } from './work-space-placement.js';
import type { ReadPageAnswerResult } from '../openchamber-control/render-page.js';
import { createBotWorkSpaceInboxTransport, botWorkSpaceInboxSettlementSchema, type BotWorkSpaceDelegationRequest } from './work-space-inbox.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { asNonEmptyString, isFunction } from '../shared/guards.js';
import { splitModel } from '../openchamber-sessions/requested-model.js';
import { isOperatorChildSession, sessionParentId } from '../session-lineage.js';
import type { BotWorkQueueCapture, BotWorkQueueSpace, BotWorkQueueTarget } from './work-queue.js';
import type { NativeWorkCheckpointOperation } from './native-work-correction.js';
import type { BotMainCreateRequest } from '../agent-server/bot-service-main-inbox-contract.js';
import type { Project, BotUpstream, CallOptions } from '../agent-server/bot-services.types.js';
import type { BotMainRequest } from '../agent-server/bot-service-main-contract.js';
import type { NativeCheckoutRequest } from './production-worktree-contracts.js';
import type { NativeArtifactAdmissionReceipt, NativeArtifactOrigin } from './native-artifacts-contract.js';
import { assertSplitNativeCheckout, splitWorkProjectAdmission } from './split-work-create.js';
import { createSplitAgentWorkCreate } from './split-agent-work-create.js';
import type { BotNativeWorkAdmission } from '../agent-server/bot-service-native-work.js';
import { admitSplitWorkDispatch, prepareSplitWorkAuxiliary, createSplitWorkQueueAdmission,
  type SplitWorkQueueMainAdmission } from './split-work-dispatch.js';
import { BotSpaceHttpError } from './isolated-transport.js';
import { botWorkPermissions as permissions, createBotWorkSessionPreparation } from './work-session-creation.js';
import { createBotWorkSessionBackends } from './work-session-backends.js';
import { createBotWorkAdmission } from './work-session-admission.js';
import { createBotWorkCheckpointAdmission } from './work-checkpoint-permissions.js';
import type { JsonValue } from '../shared/json-values.js';
import type { BotMainCreateResult } from '../agent-server/bot-service-main-inbox-contract.js';

const text = z.string().trim().min(1);
const bindingSchema = z.object({
  sessionId: text, directory: text, botId: text, projectId: text, mainSessionId: text,
  parentSessionId: text, role: z.enum(['work', 'auxiliary']),
  space: z.object({ rootSessionId: text, hostDirectory: text, spaceId: z.string().regex(/^[a-f0-9]{12}$/) }).strict().optional(),
  agent: z.object({ projectDirectory: text }).strict().optional(),
}).strict().refine((binding) => !(binding.space && binding.agent));
export type BotWorkSessionBinding = z.output<typeof bindingSchema>;
type Binding = BotWorkSessionBinding;
const delegatedReceiptSchema = z.object({ inputDigest: text, settled: botWorkSpaceInboxSettlementSchema.optional() }).strict();
const scopeSchema = z.object({
  projectId: text.optional(), directory: text.optional(), sessionId: text.optional(),
  targetSessionId: text.optional(), leadId: text.optional(), wait: z.boolean().optional(),
  share: z.unknown().optional(), file: z.unknown().optional(),
  awaitAnswer: z.boolean().optional(), answerLater: z.boolean().optional(),
});
const sessionSchema = z.object({
  id: text, location: z.object({ directory: text }), parentID: text.nullish(),
  time: z.object({ archived: z.number().nullish() }).optional(),
});
const sendResultSchema = z.object({
  action: z.literal('send'), sessionId: text, directory: text,
  model: z.object({ providerID: text, modelID: text }),
  promptDispatched: z.boolean(), dispatchedAsCommand: z.boolean(),
  baselineIdleRecordId: text.nullable().optional(), baselineAssistantMessageId: text.optional(),
  agent: text.optional(), variant: text.optional(), promptError: text.optional(),
  goalEnabled: z.boolean().optional(), goalTokenBudget: z.number().positive().optional(),
});
const archiveResultSchema = z.object({
  archived: z.array(z.object({ id: text, archivedAt: z.number().int().positive() })),
  failedIds: z.array(text),
});
const allowed = new Set([
  'projects.list', 'models.list', 'models.search', 'lead.brief', 'lead.digest',
  'render.page', 'session.create', 'session.send', 'session.status', 'session.messages', 'session.list', 'session.archive',
]);
type Options = {
  readonly dataDir: string;
  readonly mainFor: (sessionId: string) => Promise<{ readonly botId: string; readonly directory: string } | null>;
  readonly readBot: (botId: string) => Promise<BotDefinition>;
  readonly resolveProject: (projectId: string) => Promise<{ readonly id: string; readonly path: string }>;
  readonly listProjects: () => Promise<readonly { readonly id: string; readonly path: string }[]>;
  readonly clientFor: (directory: string) => { readonly session: Pick<SessionClient['session'], 'get' | 'update'> };
  readonly separated: boolean;
  readonly assertStarted: () => void;
  readonly spacePlacement?: ReturnType<typeof createBotWorkSpacePlacement> | undefined;
  readonly checkpoint?: NativeWorkCheckpointOperation;
  readonly checkpointAvailable?: () => boolean;
  readonly admitArtifactOrigin?: ((origin: NativeArtifactOrigin) => Promise<NativeArtifactAdmissionReceipt>) | undefined;
};
const spaceOrigin = 'http://space.invalid';
function refuse(code: string, message = 'This Bot session cannot control that work.', status = 403): never {
  throw new OpenChamberControlError(message, status, { code });
}

export function createBotWorkSessions(options: Options) {
  const creatingSplitRoots = new Set<string>();
  const records = createBotAdapterState({ dataDir: options.dataDir, name: 'work-sessions', schema: bindingSchema });
  const createAgentWork = createSplitAgentWorkCreate({ dataDir: options.dataDir, bindings: records });
  const delegated = createBotAdapterState({ dataDir: options.dataDir, name: 'work-session-delegation', schema: delegatedReceiptSchema });
  const read = (sessionId: string) => records.read({ sessionId });
  const canCheckpoint = createBotWorkCheckpointAdmission({ options, read, isCreating: (id) => creatingSplitRoots.has(id) });
  const projectFor = async (botId: string, projectId: string) => {
    options.assertStarted();
    const bot = await options.readBot(botId);
    if (!bot.enabled || !Object.hasOwn(bot.projects, projectId)) refuse('BOT_PROJECT_ACCESS_REQUIRED');
    if (options.separated || bot.isolated && !options.spacePlacement) refuse('BOT_WORK_PLACEMENT_UNAVAILABLE',
      'Talkable Bot work needs an owner-bound session transport for this placement. No host work was started.', 501);
    const project = await options.resolveProject(projectId);
    if (project.id !== projectId) refuse('BOT_WORK_SCOPE_MISMATCH');
    return { project, bot };
  };
  const { withCorrectionAdmission, withArtifactReadAdmission, captureCurrent, captureProofCurrent } = createBotWorkAdmission(options, records, projectFor);
  const spaceClientOptions = async (binding: Binding & { readonly space: NonNullable<Binding['space']> }, resultOnly = false) => {
    const scope = { ...binding.space, botId: binding.botId, projectId: binding.projectId };
    const placement = resultOnly ? await options.spacePlacement?.results(scope) : await options.spacePlacement?.reuse(scope);
    if (!placement || placement.state !== 'ready') refuse('BOT_WORK_PLACEMENT_UNAVAILABLE', 'The captured Space is not ready.', 503);
    if (placement.binding.capture.directory !== binding.directory || placement.binding.capture.spaceId !== binding.space.spaceId) {
      refuse('BOT_WORK_SCOPE_MISMATCH');
    }
    return { baseUrl: spaceOrigin, directory: binding.directory, fetchImpl: placement.fetchImpl, providerID: placement.binding.providerID };
  };
  const clientFor = async (binding: Binding) => binding.space
    ? createOpenCodeClient(await spaceClientOptions({ ...binding, space: binding.space })) : options.clientFor(binding.directory);
  const verify = async (binding: Binding, allowArchived = false, authorizeProject = projectFor) => {
    if (binding.agent) refuse('BOT_WORK_CONTROL_REFUSED', 'Agent work requires its private execution admission.', 501);
    const { project, bot } = await authorizeProject(binding.botId, binding.projectId);
    if (bot.isolated && !binding.space) refuse('BOT_WORK_PLACEMENT_UNAVAILABLE', 'This Bot now requires a Space.', 501);
    if (project.path !== (binding.space?.hostDirectory ?? binding.directory)) refuse('BOT_WORK_SCOPE_MISMATCH');
    const info = sessionSchema.parse(await (await clientFor(binding)).session.get({ sessionID: binding.sessionId }));
    if (info.id !== binding.sessionId || info.location.directory !== binding.directory || info.parentID) refuse('BOT_WORK_SCOPE_MISMATCH');
    if (info.time?.archived && !allowArchived) refuse('BOT_WORK_ARCHIVED');
    return bot;
  };
  const prepareCreation = createBotWorkSessionPreparation({ options, records, canCheckpoint, onSessionCreated: async (binding, bot) => {
    creatingSplitRoots.delete(binding.sessionId);
    if (!binding.space) return;
    const backend = await spaceClientOptions({ ...binding, space: binding.space });
    const entries = createOpenCodeClient(backend).experimental.session.instructions.entry;
    await entries.put({ sessionID: binding.sessionId, key: KNOWLEDGE_ENTRY_KEYS.botPurpose, value: describeBotPurpose(bot) });
    if (binding.role === 'work') await entries.put({ sessionID: binding.sessionId, key: KNOWLEDGE_ENTRY_KEYS.lead, value: BOT_WORK_GUIDANCE });
  } });
  const admit: AdmitBotControl = async (request) => {
    const { action, input, callerSessionId, contextSessionId } = request;
    const caller = callerSessionId ? await read(callerSessionId) : null;
    const main = callerSessionId ? await options.mainFor(callerSessionId) : null;
    const targetId = asNonEmptyString(input.sessionId) ?? asNonEmptyString(input.targetSessionId)
      ?? asNonEmptyString(input.leadId) ?? contextSessionId;
    const target = targetId ? await read(targetId) : null;
    if (!caller && !main) {
      if (target && (callerSessionId || action === 'session.moveToWorktree')) refuse('BOT_WORK_SCOPE_MISMATCH');
      return null;
    }
    const parsedScope = scopeSchema.safeParse(input);
    if (!parsedScope.success) refuse('BOT_WORK_INPUT_INVALID', 'Invalid Bot session scope.', 400);
    const scope = parsedScope.data;
    if (contextSessionId !== callerSessionId) refuse('BOT_WORK_SCOPE_MISMATCH');
    if (!allowed.has(action) || scope.wait === true) refuse('BOT_WORK_CONTROL_REFUSED');
    const botId = caller?.botId ?? main?.botId;
    if (!botId) refuse('BOT_WORK_SCOPE_MISMATCH');
    if (caller) await verify(caller);
    else options.assertStarted();
    if (action === 'session.create') return prepareCreation(request, { botId, caller, authorizeProject: projectFor });
    if (targetId && targetId !== callerSessionId && (!target || target.botId !== botId
      || caller && target.parentSessionId !== callerSessionId)) refuse('BOT_WORK_SCOPE_MISMATCH');
    if (target) await verify(target, action === 'session.archive');
    let placedRead: BotControlAdmission['placedRead'];
    if (target?.space && (action === 'session.status' || action === 'session.messages')) {
      const backend = await spaceClientOptions({ ...target, space: target.space });
      placedRead = { baseUrl: backend.baseUrl, fetch: backend.fetchImpl,
        headers: { 'x-opencode-directory': encodeURIComponent(backend.directory) } };
    }
    const directory = target?.directory ?? caller?.directory ?? main?.directory;
    const projectId = target?.projectId ?? caller?.projectId ?? (main && action === 'session.list' ? scope.projectId : undefined);
    if (main && action === 'session.list' && projectId) await projectFor(botId, projectId);
    if (scope.directory && scope.directory !== directory || scope.projectId && scope.projectId !== projectId) refuse('BOT_WORK_SCOPE_MISMATCH');
    if (action === 'session.send' && !target || action === 'session.archive' && (!caller || target?.parentSessionId !== callerSessionId)) refuse('BOT_WORK_SCOPE_MISMATCH');
    if (action === 'render.page' && (scope.share !== undefined || scope.file !== undefined
      || caller && scope.answerLater || caller?.role === 'auxiliary' && scope.awaitAnswer)) {
      refuse('BOT_WORK_CONTROL_REFUSED', 'Use a page with awaitAnswer in the work chat. Deferred answers and sharing are unavailable for this Bot work.');
    }
    if (caller?.role === 'auxiliary' && action.startsWith('lead.')) refuse('BOT_WORK_CONTROL_REFUSED');
    let placedArchive: BotControlAdmission['placedArchive'];
    if (target?.space && action === 'session.archive') {
      if (caller?.role !== 'work' || target.role !== 'auxiliary'
        || caller.space?.spaceId !== target.space.spaceId || caller.space.rootSessionId !== target.space.rootSessionId
        || caller.directory !== target.directory || caller.projectId !== target.projectId) refuse('BOT_WORK_SCOPE_MISMATCH');
      const binding = { ...target, space: target.space };
      const backend = await spaceClientOptions(binding);
      placedArchive = {
        client: { baseUrl: backend.baseUrl, fetch: backend.fetchImpl,
          headers: { 'x-opencode-directory': encodeURIComponent(target.directory) } },
        archive: async () => {
          const current = await read(target.sessionId);
          if (!current || digestMutationInput(current) !== digestMutationInput(target)) refuse('BOT_WORK_SCOPE_MISMATCH');
          await verify(caller);
          await verify(current, true);
          const session = await createOpenCodeClient(backend).session.get({ sessionID: current.sessionId });
          if (!(isOperatorChildSession(session) && sessionParentId(session) === caller.sessionId)) refuse('BOT_WORK_SCOPE_MISMATCH');
          const response = await backend.fetchImpl(`${backend.baseUrl}/api/openchamber/sessions/archive`, {
            method: 'POST', headers: { 'content-type': 'application/json', 'x-opencode-directory': encodeURIComponent(current.directory) },
            body: JSON.stringify({ ids: [current.sessionId] }),
          });
          const result = archiveResultSchema.parse(await response.json());
          if (result.archived.length + result.failedIds.length !== 1
            || result.archived.some(({ id }) => id !== current.sessionId)
            || result.failedIds.some((id) => id !== current.sessionId)) refuse('BOT_WORK_SCOPE_MISMATCH');
          return result;
        },
      };
    }
    let placedSend: BotControlAdmission['placedSend'];
    if (target?.space && action === 'session.send') {
      const binding = { ...target, space: target.space };
      placedSend = async (payload) => {
        await admitNative({ sessionId: target.sessionId, directory: target.directory });
        const backend = await spaceClientOptions(binding);
        const session = await createOpenCodeClient(backend).session.get({ sessionID: target.sessionId });
        const model = payload.model === undefined
          ? session.model && { providerID: session.model.providerID, modelID: session.model.id }
          : splitModel(asNonEmptyString(payload.model));
        if (!model || isAutoModel(model) || model.providerID !== backend.providerID) {
          refuse('BOT_WORK_SCOPE_MISMATCH', 'Choose a specific model from the recorded Space provider.', 400);
        }
        const response = await backend.fetchImpl(`${backend.baseUrl}/api/openchamber/sessions/${encodeURIComponent(target.sessionId)}/send`, {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-opencode-directory': encodeURIComponent(target.directory) },
          body: JSON.stringify({ directory: target.directory, prompt: payload.prompt,
            model: payload.model, agent: payload.agent, variant: payload.variant, messageId: payload.messageId,
            goal: payload.goal, goalTokenBudget: payload.goalTokenBudget, promptedBySessionId: payload.promptedBySessionId }),
        });
        const result = sendResultSchema.parse(await response.json());
        if (result.sessionId !== target.sessionId || result.directory !== target.directory
          || result.model.providerID !== backend.providerID || isAutoModel(result.model)) refuse('BOT_WORK_SCOPE_MISMATCH');
        const { baselineAssistantMessageId, baselineIdleRecordId, agent, variant, promptError, goalEnabled, goalTokenBudget, ...required } = result;
        const sent: Awaited<ReturnType<NonNullable<BotControlAdmission['placedSend']>>> = required;
        if (baselineAssistantMessageId !== undefined) sent.baselineAssistantMessageId = baselineAssistantMessageId;
        if (baselineIdleRecordId !== undefined) sent.baselineIdleRecordId = baselineIdleRecordId;
        if (agent !== undefined) sent.agent = agent;
        if (variant !== undefined) sent.variant = variant;
        if (promptError !== undefined) sent.promptError = promptError;
        if (goalEnabled !== undefined) sent.goalEnabled = goalEnabled;
        if (goalTokenBudget !== undefined) sent.goalTokenBudget = goalTokenBudget;
        return sent;
      };
    }
    const bot = await options.readBot(botId);
    const projectIds = caller ? [caller.projectId] : Object.keys(bot.projects);
    const sessions: NonNullable<BotControlAdmission['sessions']>[number][] = [];
    if (action === 'session.list' && bot.enabled && !options.separated) {
      const directories = new Map((await options.listProjects()).map((project) => [project.id, project.path]));
      for (const entry of await records.list()) {
        if (entry.agent) continue;
        if (projectId && entry.projectId !== projectId) continue;
        if (input.mine === true && entry.parentSessionId !== callerSessionId) continue;
        if (entry.botId !== botId || !Object.hasOwn(bot.projects, entry.projectId) || caller && entry.parentSessionId !== callerSessionId) continue;
        if (directories.get(entry.projectId) !== (entry.space?.hostDirectory ?? entry.directory)) continue;
        if (bot.isolated && !entry.space) continue;
        const space = entry.space;
        let listed: NonNullable<BotControlAdmission['sessions']>[number] = {
          sessionId: entry.sessionId, directory: entry.directory,
        };
        if (space) listed = { ...listed, read: async (withStatus) => {
            const current = await projectFor(botId, entry.projectId);
            if (current.project.path !== space.hostDirectory) refuse('BOT_WORK_SCOPE_MISMATCH');
            const client = createOpenCodeClient(await spaceClientOptions({ ...entry, space }));
            const record = await client.session.get({ sessionID: entry.sessionId });
            const statuses = withStatus ? await client.session.active().catch(() => null) : null;
            return { record, statuses };
          } };
        sessions.push(listed);
      }
    }
    let admission: BotControlAdmission = { input: action === 'session.list' ? { ...input, children: true } : input,
      directory: action === 'session.list' ? caller?.directory ?? null : directory ?? null,
      projectIds };
    if (action === 'session.list') admission = { ...admission, sessions };
    if (action === 'render.page') admission = { ...admission, nativePage: true };
    if (placedRead) admission = { ...admission, placedRead };
    if (placedSend) admission = { ...admission, placedSend };
    if (placedArchive) admission = { ...admission, placedArchive };
    return admission;
  };
  const admitBoundNative = async (
    { sessionId, directory }: Pick<Parameters<SessionDispatchAdmission>[0], 'sessionId' | 'directory'>,
    authorizeProject: typeof projectFor,
  ) => {
    const binding = await read(sessionId);
    if (!binding) return false;
    await verify(binding, false, authorizeProject);
    if (directory !== undefined && directory !== binding.directory) refuse('BOT_WORK_SCOPE_MISMATCH');
    const { bot } = await authorizeProject(binding.botId, binding.projectId);
    const access = bot.projects[binding.projectId];
    const canEditInSpace = Boolean(binding.space) && (access === 'pr' || access === 'merge');
    await (await clientFor(binding)).session.update({ sessionID: sessionId,
      permissions: permissions(binding.role === 'auxiliary', canEditInSpace,
        options.separated ? await canCheckpoint(binding) ? 'checkpoint' : undefined : canEditInSpace ? 'general' : undefined) });
    return true;
  };
  const admitNative = (input: Parameters<typeof admitBoundNative>[0]) => admitBoundNative(input, projectFor);
  const prepareSplitMainCreation = async (request: BotMainCreateRequest, expected: Project, isolated: boolean) => {
    const botId = request.main.capture.botId;
    if (request.sessionId !== request.main.capture.session.sessionId || expected.id !== request.parameters.projectId) refuse('BOT_WORK_SCOPE_MISMATCH');
    const authorizeProject = splitWorkProjectAdmission(options, request.main, { ...expected, isolated });
    const { creation } = await prepareCreation({
      action: 'session.create', input: request.parameters, callerSessionId: request.sessionId, contextSessionId: request.sessionId,
    }, { botId, caller: null, authorizeProject, main: request.main });
    creatingSplitRoots.add(creation.allocation.sessionId);
    return {
      creation,
      createAgent: (upstream: BotUpstream, isSpaceSession: BotNativeWorkAdmission['isSpaceSession'], control: CallOptions) =>
        createAgentWork({ request, project: expected, sessionId: creation.allocation.sessionId,
          assertCurrent: () => authorizeProject(botId, expected.id) }, { upstream, isSpaceSession }, control),
      release: () => { creatingSplitRoots.delete(creation.allocation.sessionId); },
      assertCurrent: () => authorizeProject(botId, expected.id),
      admitDispatch: async (input: Parameters<SessionDispatchAdmission>[0]) => {
        const binding = await read(input.sessionId);
        if (input.sessionId !== creation.allocation.sessionId || !binding?.space || binding.role !== 'work'
          || binding.mainSessionId !== request.sessionId || binding.parentSessionId !== request.sessionId
          || binding.botId !== botId || binding.projectId !== expected.id) refuse('BOT_WORK_SCOPE_MISMATCH');
        if (!await admitBoundNative(input, authorizeProject)) refuse('BOT_WORK_SCOPE_MISMATCH');
      },
    };
  };
  const admitDispatch: SessionDispatchAdmission = async (input) => { await admitNative(input); };
  const backends = createBotWorkSessionBackends({ read, spaceClientOptions });
  const answerPlacedPage = async ({ sessionId, callId, answer }: ReadPageAnswerResult,
    admitMainSession?: Parameters<typeof admitSplitWorkDispatch>[0]['admitMainSession']) => {
    const binding = await read(sessionId);
    if (!binding?.space) return null;
    if (binding.role !== 'work') refuse('BOT_WORK_CONTROL_REFUSED');
    if (options.separated) {
      if (!admitMainSession) refuse('BOT_WORK_PLACEMENT_UNAVAILABLE');
      await admitSplitWorkDispatch({ options, read, admitBoundNative, admitMainSession }, { sessionId, directory: binding.directory });
    } else await verify(binding);
    const backend = await spaceClientOptions({ ...binding, space: binding.space });
    const fields = answer.answered ? { summary: answer.summary, data: answer.data }
      : answer.reason === 'declined' ? { declined: true } : { notDrawn: answer.errors };
    try {
      const response = await backend.fetchImpl(`${backend.baseUrl}/api/openchamber/render/answer`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, callId, ...fields }),
      });
      return z.object({ answered: z.boolean() }).parse(await response.json());
    } catch (error) {
      if (!(error instanceof BotSpaceHttpError)) throw error;
      const failure = z.object({ error: z.string() }).parse(await error.response.json());
      throw new OpenChamberControlError(failure.error, error.response.status);
    }
  };
  const pullDelegation = async (spaceId: string, sessionId: string, owner: ((request: BotWorkSpaceDelegationRequest) => Promise<JsonValue>) | {
    readonly create: (request: BotWorkSpaceDelegationRequest) => Promise<BotMainCreateResult>;
    readonly admit: (sessionId: string) => Promise<boolean>;
  }) => {
    const binding = await read(sessionId);
    if (!binding?.space || binding.space.spaceId !== spaceId || binding.role !== 'work'
      || binding.space.rootSessionId !== sessionId) refuse('BOT_WORK_SCOPE_MISMATCH');
    const authorize = isFunction(owner) ? () => verify(binding) : () => owner.admit(sessionId);
    const create = isFunction(owner) ? owner : owner.create;
    await authorize();
    const client = await spaceClientOptions({ ...binding, space: binding.space });
    const inbox = createBotWorkSpaceInboxTransport({ fetchImpl: client.fetchImpl });
    const page = await inbox.pending(sessionId);
    const admitArtifactOrigin = async (origin: NativeArtifactOrigin) => {
      if (!options.admitArtifactOrigin) refuse('BOT_NATIVE_ARTIFACT_ORIGIN_UNAVAILABLE', 'Native artifact origin admission is unavailable.', 501);
      return options.admitArtifactOrigin(origin);
    };
    for (const entry of page.requests) {
      const key = { spaceId, sessionId, requestId: entry.id };
      await delegated.own(key, async () => {
        const inputDigest = digestMutationInput(entry.request);
        const previous = await delegated.read(key);
        if (previous && previous.inputDigest !== inputDigest) refuse('BOT_WORK_SPACE_INBOX_CHANGED');
        if (previous?.settled) {
          if (entry.request.parameters.action === 'work.checkpoint') {
            if (options.separated) await captureCurrent(sessionId);
            else await withCorrectionAdmission(sessionId, async () => {});
          }
          if (entry.request.parameters.action === 'work.artifact-origin') {
            await admitArtifactOrigin({ sessionId, messageId: entry.request.parameters.messageId, callId: entry.request.callId });
          }
          await inbox.settle(previous.settled);
          return;
        }
        if (!previous) await delegated.write(key, { inputDigest });
        let reply: z.output<typeof botWorkSpaceInboxSettlementSchema>['reply'];
        try {
          await authorize();
          const parameters = entry.request.parameters;
          let result: unknown;
          switch (parameters.action) {
            case 'work.checkpoint':
              if (!options.checkpoint) refuse('BOT_NATIVE_CHECKPOINT_UNAVAILABLE', 'Native checkpoint authoring is unavailable.', 501);
              result = await options.checkpoint(sessionId, parameters.phase);
              break;
            case 'work.artifact-origin':
              result = await admitArtifactOrigin({ sessionId, messageId: parameters.messageId, callId: entry.request.callId });
              break;
            case 'session.create':
            case undefined:
              if (previous) refuse('BOT_WORK_DELEGATION_OUTCOME_UNKNOWN', 'The prior delegation was not confirmed.', 409);
              result = await create({ ...entry.request, parameters });
              break;
            default: parameters satisfies never; refuse('BOT_WORK_INPUT_INVALID');
          }
          reply = { ok: true, result: z.json().parse(result) };
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          const failure = z.object({ code: z.string().regex(/^BOT_[A-Z0-9_]+$/).optional(), statusCode: z.number().int().min(400).max(599).optional() }).safeParse(error).data;
          reply = { ok: false, error: { code: failure?.code ?? 'BOT_WORK_DELEGATION_REFUSED',
            status: failure?.statusCode ?? 409, state: 'needs-you' } };
        }
        const settled = { ...entry, reply };
        await delegated.write(key, { inputDigest, settled });
        await inbox.settle(settled);
      });
    }
  };
  const recoverDelegations = async (spaceId: string, create: Parameters<typeof pullDelegation>[2]) => {
    for (const binding of await records.list()) {
      if (binding.space?.spaceId === spaceId && binding.role === 'work') await pullDelegation(spaceId, binding.sessionId, create);
    }
  };
  const captureQueue = async (sessionId: string): Promise<BotWorkQueueCapture> => {
    const binding = await read(sessionId);
    if (!binding?.space) refuse('BOT_WORK_SCOPE_MISMATCH');
    const backend = await spaceClientOptions({ ...binding, space: binding.space });
    return { ...binding.space, botId: binding.botId, projectId: binding.projectId,
      directory: binding.directory, providerID: backend.providerID };
  };
  const readQueueSpace = async (capture: BotWorkQueueCapture): Promise<BotWorkQueueSpace> => {
    const binding = await read(capture.rootSessionId);
    if (!binding?.space || binding.role !== 'work'
      || binding.botId !== capture.botId || binding.projectId !== capture.projectId
      || binding.directory !== capture.directory || binding.space.rootSessionId !== capture.rootSessionId
      || binding.space.spaceId !== capture.spaceId || binding.space.hostDirectory !== capture.hostDirectory) refuse('BOT_WORK_SCOPE_MISMATCH');
    const backend = await spaceClientOptions({ ...binding, space: binding.space });
    if (backend.providerID !== capture.providerID) refuse('BOT_WORK_SCOPE_MISMATCH');
    return {
      dispatchAdmission: 'queue',
      fetchInCapturedSpace: backend.fetchImpl,
      syncKnowledgeInCapturedSpace: async ({ sessionId }) => {
        const response = await backend.fetchImpl(`${spaceOrigin}/api/session-knowledge/sync`, {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-opencode-directory': encodeURIComponent(capture.directory) },
          body: JSON.stringify({ sessionId, directory: capture.directory }),
        });
        if (!z.object({ synced: z.literal(true) }).safeParse(await response.json()).success) {
          refuse('BOT_WORK_KNOWLEDGE_UNAVAILABLE', 'The captured Space did not confirm knowledge synchronization.', 503);
        }
      },
      prepareGoalInCapturedSpace: async () => {
        refuse('BOT_WORK_GOAL_UNAVAILABLE', 'Bot work goals require continuation admission in their captured Space.', 501);
      },
    };
  };
  const assertQueueDispatch = async ({ capture, sessionId }: BotWorkQueueTarget) => {
    const binding = await read(sessionId);
    if (!binding?.space || binding.botId !== capture.botId || binding.projectId !== capture.projectId
      || binding.directory !== capture.directory || binding.space.rootSessionId !== capture.rootSessionId
      || binding.space.spaceId !== capture.spaceId || binding.space.hostDirectory !== capture.hostDirectory) refuse('BOT_WORK_SCOPE_MISMATCH');
    if (!await admitNative({ sessionId, directory: capture.directory })) refuse('BOT_WORK_SCOPE_MISMATCH');
  };
  const withGoalAdmission = <Result>(sessionId: string, operation: (scope: {
    readonly target: BotWorkQueueTarget; readonly fetchImpl: BotWorkQueueSpace['fetchInCapturedSpace'];
  }) => Promise<Result>) => records.own({ sessionId }, async () => {
    const binding = await read(sessionId);
    if (options.separated || !binding?.space) refuse('BOT_WORK_SCOPE_MISMATCH');
    const target = { sessionId, capture: await captureQueue(sessionId) };
    await assertQueueDispatch(target);
    return operation({ target, fetchImpl: (await readQueueSpace(target.capture)).fetchInCapturedSpace });
  });
  const splitQueueAdmission = (withMainAdmission: SplitWorkQueueMainAdmission) => createSplitWorkQueueAdmission({
    options, read, admitBoundNative, captureQueue, readQueueSpace,
    own: (sessionId, operation) => records.own({ sessionId }, operation),
  }, withMainAdmission);
  return { admit, admitDispatch, admitNative, prepareSplitMainCreation,
    prepareSplitAuxiliaryCreation: (request: BotWorkSpaceDelegationRequest,
      admitMainSession: Parameters<typeof admitSplitWorkDispatch>[0]['admitMainSession']) =>
      prepareSplitWorkAuxiliary({ options, read, admitBoundNative, admitMainSession, prepareCreation, spaceClientOptions }, request),
    admitDirectNative: (input: Parameters<typeof admitNative>[0],
      admitMainSession: Parameters<typeof admitSplitWorkDispatch>[0]['admitMainSession']) => options.separated
      ? admitSplitWorkDispatch({ options, read, admitBoundNative, admitMainSession }, input) : admitNative(input),
    assertSplitNativeCheckout: (request: NativeCheckoutRequest, main: BotMainRequest) =>
      assertSplitNativeCheckout({ options, read, isCreating: () => creatingSplitRoots.has(request.owner.sessionId) }, request, main),
    read, list: records.list, withCorrectionAdmission, withArtifactReadAdmission, captureCurrent, captureProofCurrent, withGoalAdmission, captureQueue, readQueueSpace, assertQueueDispatch, splitQueueAdmission,
    ...backends, answerPlacedPage, pullDelegation, recoverDelegations, assertInference: async (sessionId: string) => {
    await admitNative({ sessionId });
  } };
}
