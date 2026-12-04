import type { BotWorkSessionBinding, createBotWorkSessions } from './work-sessions.js';
import type { BotMainSession } from './main-sessions.js';
import type { SessionDispatchAdmission } from '../openchamber-sessions/dispatch-admission.js';
import { OpenChamberControlError } from '../openchamber-control/error.js';
import { splitWorkProjectAdmission } from './split-work-create.js';
import { readBotSpaceOptions } from './space-options.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import type { createBotWorkSessionPreparation } from './work-session-creation.js';
import type { BotWorkSpaceDelegationRequest } from './work-space-inbox.js';

type Input = Pick<Parameters<SessionDispatchAdmission>[0], 'sessionId' | 'directory'>;
type Options = {
  readonly options: Parameters<typeof createBotWorkSessions>[0];
  readonly read: (sessionId: string) => Promise<BotWorkSessionBinding | null>;
  readonly admitBoundNative: (
    input: Input,
    authorizeProject: (botId: string, projectId: string) => Promise<{
      readonly bot: Awaited<ReturnType<Options['options']['readBot']>>;
      readonly project: { readonly id: string; readonly path: string };
    }>,
  ) => Promise<boolean>;
  readonly admitMainSession: (sessionId: string) => Promise<BotMainSession | null>;
};
const refuse = (): never => {
  throw new OpenChamberControlError('The direct follow-up needs its current captured Space work root.', 403,
    { code: 'BOT_WORK_SCOPE_MISMATCH' });
};

async function captureSplitWorkAdmission(owners: Options, input: Input) {
  const { options, read, admitMainSession } = owners;
  options.assertStarted();
  const binding = await read(input.sessionId);
  if (!options.separated || !options.spacePlacement || !binding?.space || binding.agent
    || binding.sessionId !== input.sessionId || binding.role !== 'work'
    || binding.space.rootSessionId !== input.sessionId || binding.parentSessionId !== binding.mainSessionId
    || input.directory !== undefined && input.directory !== binding.directory) return refuse();
  const placement = await options.spacePlacement.readSplitCapture({
    ...binding.space, botId: binding.botId, projectId: binding.projectId,
  });
  if (placement.state !== 'ready' || placement.capture.spaceId !== binding.space.spaceId
    || placement.capture.directory !== binding.directory || placement.main.capture.botId !== binding.botId
    || placement.main.capture.session.sessionId !== binding.mainSessionId) return refuse();
  const authorize = splitWorkProjectAdmission(options, placement.main, {
    id: binding.projectId, path: binding.space.hostDirectory, isolated: true,
  });
  const current = async (botId: string, projectId: string) => {
    const main = await admitMainSession(binding.mainSessionId);
    if (!main || main.sessionId !== binding.mainSessionId
      || main.createdAt !== placement.main.capture.session.createdAt) return refuse();
    const latest = await options.spacePlacement?.readSplitCapture({
      ...binding.space, rootSessionId: input.sessionId, botId: binding.botId, projectId: binding.projectId,
      hostDirectory: placement.hostDirectory,
    });
    if (digestMutationInput(await read(input.sessionId)) !== digestMutationInput(binding)
      || digestMutationInput(latest) !== digestMutationInput(placement)) return refuse();
    const admitted = await authorize(botId, projectId);
    readBotSpaceOptions(admitted.bot.space, { providerID: placement.providerID });
    return admitted;
  };
  return { binding: { ...binding, space: binding.space }, current };
}

export async function admitSplitWorkDispatch(owners: Options, input: Input): Promise<boolean> {
  const { binding, current } = await captureSplitWorkAdmission(owners, input);
  if (!await owners.admitBoundNative(input, current)) return refuse();
  await current(binding.botId, binding.projectId);
  return true;
}

export async function prepareSplitWorkAuxiliary(owners: Options & {
  readonly prepareCreation: ReturnType<typeof createBotWorkSessionPreparation>;
}, request: BotWorkSpaceDelegationRequest) {
  const root = { sessionId: request.sessionId };
  const { binding, current } = await captureSplitWorkAdmission(owners, root);
  const authorizeProject: typeof current = async (botId, projectId) => {
    await admitSplitWorkDispatch(owners, root);
    return current(botId, projectId);
  };
  const { creation } = await owners.prepareCreation({
    action: 'session.create', input: request.parameters,
    callerSessionId: request.sessionId, contextSessionId: request.sessionId,
  }, { botId: binding.botId, caller: binding, authorizeProject });
  return {
    creation, projectId: binding.projectId, projectDirectory: binding.space.hostDirectory,
    assertCurrent: () => authorizeProject(binding.botId, binding.projectId),
    admitDispatch: async (input: Parameters<SessionDispatchAdmission>[0]) => {
      const auxiliary = await owners.read(input.sessionId);
      if (input.sessionId !== creation.allocation.sessionId || auxiliary?.role !== 'auxiliary'
        || auxiliary.parentSessionId !== binding.sessionId || auxiliary.mainSessionId !== binding.mainSessionId
        || auxiliary.botId !== binding.botId || auxiliary.projectId !== binding.projectId
        || auxiliary.directory !== binding.directory
        || digestMutationInput(auxiliary.space) !== digestMutationInput(binding.space)) return refuse();
      if (!await owners.admitBoundNative(input, authorizeProject)) return refuse();
    },
  };
}
