import type { BotWorkSessionBinding, createBotWorkSessions } from './work-sessions.js';
import type { BotMainSession } from './main-sessions.js';
import type { SessionDispatchAdmission } from '../openchamber-sessions/dispatch-admission.js';
import { OpenChamberControlError } from '../openchamber-control/error.js';
import { splitWorkProjectAdmission } from './split-work-create.js';
import { readBotSpaceOptions } from './space-options.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import type { createBotWorkSessionPreparation } from './work-session-creation.js';
import type { BotWorkSpaceDelegationRequest } from './work-space-inbox.js';
import type { BotWorkQueueCapture, BotWorkQueueSpace, BotWorkQueueTarget } from './work-queue.js';
import { createOpenCodeClient } from '../openchamber-sessions/opencode-client.js';
import { sessionSelectionOf } from '../openchamber-sessions/selection.js';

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
// The main owner holds its canonical lock and supplies its existing admission
// body without reacquiring that lock. Never pass the locking public admit here.
export type SplitWorkQueueMainAdmission = <Result>(sessionId: string,
  operation: (admitMainSession: Options['admitMainSession']) => Promise<Result>) => Promise<Result>;
type QueueScope = { readonly target: BotWorkQueueTarget; readonly fetchImpl: BotWorkQueueSpace['fetchInCapturedSpace'] };
type QueueAdmission = <Result>(sessionId: string,
  operation: (scope: QueueScope, assertCurrent: (kind: 'scope' | 'effect') => Promise<void>) => Promise<Result>) => Promise<Result>;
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

export function createSplitWorkQueueAdmission(owners: Omit<Options, 'admitMainSession'> & {
  readonly own: <Result>(sessionId: string, operation: () => Promise<Result>) => Promise<Result>;
  readonly captureQueue: (sessionId: string) => Promise<BotWorkQueueCapture>;
  readonly readQueueSpace: (capture: BotWorkQueueCapture) => Promise<BotWorkQueueSpace>;
}, withMainAdmission: SplitWorkQueueMainAdmission) {
  const withCurrent = async <Result>(sessionId: string,
    operation: (assertCurrent: (kind: 'scope' | 'effect') => Promise<void>) => Promise<Result>) => {
    const binding = await owners.read(sessionId);
    if (!binding?.space || binding.sessionId !== sessionId || binding.agent || !owners.options.separated) return refuse();
    const space = binding.space;
    return withMainAdmission(binding.mainSessionId, (admitMainSession) =>
      owners.own(sessionId, async () => {
        const rootInput = { sessionId: space.rootSessionId, directory: binding.directory };
        const { binding: root, current } = await captureSplitWorkAdmission({ ...owners, admitMainSession }, rootInput);
        if (binding.mainSessionId !== root.mainSessionId || binding.botId !== root.botId
          || binding.projectId !== root.projectId || binding.directory !== root.directory
          || digestMutationInput(binding.space) !== digestMutationInput(root.space)) return refuse();
        switch (binding.role) {
          case 'work':
            if (sessionId !== root.sessionId) return refuse();
            break;
          case 'auxiliary':
            if (binding.parentSessionId !== root.sessionId) return refuse();
            break;
          default: return binding.role satisfies never;
        }
        const assertCurrent = async (kind: 'scope' | 'effect') => {
          if (digestMutationInput(await owners.read(sessionId)) !== digestMutationInput(binding)) return refuse();
          if (kind === 'effect') {
            if (!await owners.admitBoundNative(rootInput, current)) return refuse();
            if (sessionId !== root.sessionId
              && !await owners.admitBoundNative({ sessionId, directory: binding.directory }, current)) return refuse();
          }
          await current(binding.botId, binding.projectId);
        };
        // Scope entry checks current owner state; native permission refresh belongs to each captured effect.
        await assertCurrent('scope');
        return operation(assertCurrent);
      }));
  };
  const withAdmission: QueueAdmission = (sessionId, operation) =>
    withCurrent(sessionId, async (assertCurrent) => {
      const target = { sessionId, capture: await owners.captureQueue(sessionId) };
      const space = await owners.readQueueSpace(target.capture);
      let held = true;
      const fetchImpl: BotWorkQueueSpace['fetchInCapturedSpace'] = (input, init) => held
        ? assertCurrent('effect').then(() => space.fetchInCapturedSpace(input, init))
        : withCurrent(sessionId, async (assertCurrent) => {
          if (digestMutationInput(await owners.captureQueue(sessionId)) !== digestMutationInput(target.capture)) return refuse();
          const current = await owners.readQueueSpace(target.capture);
          await assertCurrent('scope');
          return current.fetchInCapturedSpace;
        }).then((fetchInCapturedSpace) => fetchInCapturedSpace(input, init));
      try { return await operation({ target, fetchImpl }, async (kind) => { await assertCurrent(kind); }); }
      finally { held = false; }
    });
  const assertDispatch = (target: BotWorkQueueTarget) => withAdmission(target.sessionId, async (scope) => {
    if (digestMutationInput(scope.target) !== digestMutationInput(target)) return refuse();
  });
  return {
    withGoalAdmission: withAdmission, assertQueueDispatch: assertDispatch,
    readQueueSpace: async (capture: BotWorkQueueCapture): Promise<BotWorkQueueSpace> => {
      const space = await owners.readQueueSpace(capture);
      const within = <Result>(sessionId: string, operation: (
        scope: QueueScope, assertCurrent: (kind: 'scope' | 'effect') => Promise<void>,
      ) => Promise<Result>) =>
        withAdmission(sessionId, (scope, assertCurrent) => {
          if (digestMutationInput(scope.target.capture) !== digestMutationInput(capture)) return refuse();
          return operation(scope, assertCurrent);
        });
      return { ...space, dispatchAdmission: 'captured',
          fetchInCapturedSpace: (input, init) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            const session = /^\/api\/(?:experimental\/)?session\/([^/]+)/.exec(url.pathname)?.[1];
            const sessionId = session && session !== 'active' ? decodeURIComponent(session) : capture.rootSessionId;
            return within(sessionId, (scope) => scope.fetchImpl(input, init));
          },
        syncKnowledgeInCapturedSpace: (target) => within(target.sessionId, async (_scope, assertCurrent) => {
          if (digestMutationInput(target.capture) !== digestMutationInput(capture)) return refuse();
          await assertCurrent('effect');
          await space.syncKnowledgeInCapturedSpace(target);
        }),
      };
    },
  };
}

export async function prepareSplitWorkAuxiliary(owners: Options & {
  readonly prepareCreation: ReturnType<typeof createBotWorkSessionPreparation>;
  readonly spaceClientOptions: (binding: BotWorkSessionBinding & { readonly space: NonNullable<BotWorkSessionBinding['space']> }) => Promise<{
    readonly baseUrl: string; readonly directory: string;
    readonly fetchImpl: NonNullable<Parameters<typeof createOpenCodeClient>[0]['fetchImpl']>;
  }>;
}, request: BotWorkSpaceDelegationRequest) {
  const root = { sessionId: request.sessionId };
  const { binding, current } = await captureSplitWorkAdmission(owners, root);
  const authorizeProject: typeof current = async (botId, projectId) => {
    await admitSplitWorkDispatch(owners, root);
    return current(botId, projectId);
  };
  // Without a requested model the defaults resolve outside the Space's grant; the
  // verified parent's current native selection in its captured Space is the safe one.
  // OpenCode stores the `default` variant sentinel on sessions without a named
  // effort; inheriting it explicitly fails the catalog variant check.
  const input = { ...request.parameters };
  if (input.model === undefined) {
    const client = createOpenCodeClient(await owners.spaceClientOptions(binding));
    const parent = sessionSelectionOf(await client.session.get({ sessionID: binding.sessionId }));
    if (parent.model) {
      input.model = `${parent.model.providerID}/${parent.model.modelID}`;
      if (parent.variant && parent.variant !== 'default') input.variant ??= parent.variant;
    }
    if (parent.agent) input.agent ??= parent.agent;
  }
  const { creation } = await owners.prepareCreation({
    action: 'session.create', input,
    callerSessionId: request.sessionId, contextSessionId: request.sessionId,
  }, { botId: binding.botId, caller: binding, authorizeProject });
  return {
    creation, parameters: input, projectId: binding.projectId, projectDirectory: binding.space.hostDirectory,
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
