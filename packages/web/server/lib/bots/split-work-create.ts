import { botMainCreateResultSchema } from '../agent-server/bot-service-main-inbox-contract.js';
import type { z } from 'zod';
import type { BotUpstream } from '../agent-server/bot-services.types.js';
import type { createDispatchResultsRuntime } from '../dispatch-results/runtime.js';
import type { BotWorkSessionBinding, createBotWorkSessions } from './work-sessions.js';
import type { createOwnerBotMainCreate } from './owner-main-create.js';
import { OpenChamberControlError } from '../openchamber-control/error.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import type { BotMainRequest } from '../agent-server/bot-service-main-contract.js';
import type { NativeCheckoutRequest } from './production-worktree-contracts.js';
import type { BotNativeWorkAdmission } from '../agent-server/bot-service-native-work.js';
import { createSplitPlacedWork, registerSplitWorkResult } from './split-work-native.js';

type Create = Parameters<typeof createOwnerBotMainCreate>[0]['create'];
type Options = {
  readonly upstream: BotUpstream;
  readonly work: Pick<ReturnType<typeof createBotWorkSessions>, 'prepareSplitMainCreation'>;
  readonly results: Pick<ReturnType<typeof createDispatchResultsRuntime>, 'register'>;
  readonly isSpaceSession: BotNativeWorkAdmission['isSpaceSession'];
};
type WorkOptions = Parameters<typeof createBotWorkSessions>[0];
const refuseScope = (): never => {
  throw new OpenChamberControlError('The split work no longer matches its private owner.', 403, { code: 'BOT_WORK_SCOPE_MISMATCH' });
};

export function splitWorkProjectAdmission(options: WorkOptions, main: BotMainRequest,
  expected: NativeCheckoutRequest['project'] & { readonly isolated: boolean }) {
  return async (botId: string, projectId: string) => {
    options.assertStarted();
    if (!options.separated || expected.isolated && !options.spacePlacement) {
      throw new OpenChamberControlError('Split native work requires its placement owner.', 501, { code: 'BOT_WORK_PLACEMENT_UNAVAILABLE' });
    }
    const current = await options.mainFor(main.capture.session.sessionId);
    if (botId !== main.capture.botId || current?.botId !== botId || projectId !== expected.id) refuseScope();
    const bot = await options.readBot(botId);
    const registered = await options.listProjects();
    const matches = registered.filter((project) => project.id === projectId);
    const project = matches[0];
    if (bot.id !== botId || !bot.enabled || !Object.hasOwn(bot.projects, projectId)
      || !Object.hasOwn(bot.projects, main.projectId)
      || registered.filter((entry) => entry.id === main.projectId).length !== 1
      || matches.length !== 1 || !project) {
      throw new OpenChamberControlError('The Bot needs current registered project access.', 403, { code: 'BOT_PROJECT_ACCESS_REQUIRED' });
    }
    if (project.path !== expected.path) refuseScope();
    if (bot.isolated !== expected.isolated) refuseScope();
    return { bot, project };
  };
}

export async function assertSplitNativeCheckout(owners: {
  readonly options: WorkOptions;
  readonly read: (sessionId: string) => Promise<BotWorkSessionBinding | null>;
  readonly isCreating: () => boolean;
}, request: NativeCheckoutRequest, currentMain: BotMainRequest) {
  const { options, read } = owners;
  options.assertStarted();
  const placement = options.spacePlacement;
  if (!options.separated || !placement) return refuseScope();
  const scope = { rootSessionId: request.owner.sessionId, botId: request.owner.botId,
    projectId: request.project.id, hostDirectory: request.project.path };
  const capture = await placement.readSplitNativeCapture(scope);
  if (digestMutationInput(capture.main) !== digestMutationInput(currentMain)
    || capture.main.capture.botId !== request.owner.botId) refuseScope();
  const binding = await read(request.owner.sessionId);
  if (binding && (binding.sessionId !== scope.rootSessionId || binding.role !== 'work'
    || binding.botId !== scope.botId || binding.projectId !== scope.projectId
    || binding.mainSessionId !== capture.main.capture.session.sessionId || binding.parentSessionId !== binding.mainSessionId
    || binding.space?.rootSessionId !== scope.rootSessionId || binding.space.hostDirectory !== scope.hostDirectory
    || binding.space.spaceId !== capture.capture?.spaceId || binding.directory !== capture.capture?.directory)) refuseScope();
  const creating = owners.isCreating();
  switch (capture.state) {
    case 'pending':
      if (!creating) refuseScope();
      break;
    case 'ready':
      if (!binding) refuseScope();
      if (!creating) await placement.assertSplitNativeSession(scope);
      break;
    default: return capture satisfies never;
  }
  const { bot } = await splitWorkProjectAdmission(options, capture.main, { ...request.project, isolated: true })(scope.botId, scope.projectId);
  const access = bot.projects[scope.projectId];
  if (access !== 'pr' && access !== 'merge') {
    throw new OpenChamberControlError('Native checkout access requires pr or merge.', 403, { code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  }
  if (creating && !owners.isCreating()) refuseScope();
  return bot;
}

export function createSplitBotWorkCreate(options: Options): Create {
  return async ({ request, project, bot }, control) => {
    control.signal?.throwIfAborted();
    const isolated = bot.isolated;
    const admitted = await options.work.prepareSplitMainCreation(request, { ...project }, isolated);
    try {
      const input = request.parameters;
      if (!isolated) {
        const dispatchedAt = Date.now();
        const result = await admitted.createAgent(options.upstream, options.isSpaceSession, control);
        const { selection, ...created } = result;
        const reply: z.input<typeof botMainCreateResultSchema> = {
          ...created,
          model: { providerID: selection.providerID, modelID: selection.modelID },
          resultDelivery: await registerSplitWorkResult(options.results, { parentSessionId: request.sessionId,
            sessionId: result.sessionId, dispatchedAt, afterIdleId: null }, result.promptDispatched),
        };
        if (input.title) reply.title = input.title.trim();
        if (selection.agent) reply.agent = selection.agent;
        if (selection.variant) reply.variant = selection.variant;
        return botMainCreateResultSchema.parse(reply);
      }
      return await createSplitPlacedWork({ upstream: options.upstream, results: options.results, admitted },
        { sessionId: request.sessionId, parameters: input, projectId: project.id, projectDirectory: project.path }, control);
    } finally { admitted.release(); }
  };
}
