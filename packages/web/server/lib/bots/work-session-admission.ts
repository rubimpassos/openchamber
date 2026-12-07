import { OpenChamberControlError } from '../openchamber-control/error.js';
import type { createBotAdapterState } from './adapter-state.js';
import type { BotDefinition } from './config.js';
import type { NativeWorkProofAdmission, NativeWorkProofCapture } from './native-work-proof.js';
import type { BotWorkSessionBinding, createBotWorkSessions } from './work-sessions.js';
import type { BotWorkNativeCorrectionCapture } from './work-space-placement.js';
import { assertSplitNativeCheckout, splitWorkProjectAdmission } from './split-work-create.js';
import { nativeWorkCorrectionCaptureSchema, type NativeWorkCorrectionCapture } from './native-work-correction-backend.js';

type Options = Parameters<typeof createBotWorkSessions>[0];
type Records = Pick<ReturnType<typeof createBotAdapterState<BotWorkSessionBinding>>, 'own' | 'read'>;
type ProjectAccess = {
  readonly project: { readonly id: string; readonly path: string };
  readonly bot: BotDefinition;
};
type Root = ProjectAccess & {
  readonly work: BotWorkSessionBinding & { readonly space: NonNullable<BotWorkSessionBinding['space']> };
};
type ReadCurrent = Pick<Root, 'work' | 'bot'> & {
  readonly placement: BotWorkNativeCorrectionCapture;
  readonly assertOriginAuthor: () => Promise<void>;
};

function refuse(code: string): never {
  throw new OpenChamberControlError('This Bot session cannot control that work.', 403, { code });
}

export function createBotWorkAdmission(options: Options, records: Records,
  projectFor: (botId: string, projectId: string) => Promise<ProjectAccess>) {
  const withRoot = <Result>(sessionId: string, operation: (current: Root) => Promise<Result>, authorizeProject = projectFor) =>
    records.own({ sessionId }, async () => {
      options.assertStarted();
      const work = await records.read({ sessionId });
      if (!work?.space || work.role !== 'work' || work.sessionId !== sessionId
        || work.space.rootSessionId !== sessionId) refuse('BOT_WORK_SCOPE_MISMATCH');
      const current = await authorizeProject(work.botId, work.projectId);
      return operation({ ...current, work: { ...work, space: work.space } });
    });
  const placementFor = async ({ work, project }: Root) => {
    if (project.path !== work.space.hostDirectory || !options.spacePlacement) refuse('BOT_WORK_SCOPE_MISMATCH');
    const placement = await options.spacePlacement.readNativeCorrectionCapture({
      ...work.space, botId: work.botId, projectId: work.projectId,
    });
    if (placement.capture.spaceId !== work.space.spaceId || placement.capture.directory !== work.directory) {
      refuse('BOT_WORK_SCOPE_MISMATCH');
    }
    return placement;
  };
  const withCorrectionAdmission: NativeWorkProofAdmission['withCurrent'] = async (sessionId, operation) => {
    options.assertStarted();
    if (options.separated) refuse('BOT_NATIVE_CORRECTION_UNAVAILABLE');
    return withRoot(sessionId, async (current) => {
      const { bot, work, project } = current;
      const access = bot.projects[project.id];
      if (access !== 'pr' && access !== 'merge') refuse('BOT_PROJECT_ACCESS_REQUIRED');
      const placement = await placementFor(current);
      return operation({ local: true, bot, work, placement, proof: bot.proof });
    });
  };
  const artifactProjectFor = options.separated ? async (botId: string, projectId: string) => {
    const bot = await options.readBot(botId);
    const matches = (await options.listProjects()).filter((project) => project.id === projectId);
    const project = matches[0];
    if (bot.id !== botId || !bot.enabled || !Object.hasOwn(bot.projects, projectId)
      || matches.length !== 1 || !project) refuse('BOT_PROJECT_ACCESS_REQUIRED');
    return { bot, project };
  } : projectFor;
  const captureProofCurrent = async (sessionId: string): Promise<NativeWorkProofCapture> => {
    options.assertStarted();
    if (!options.separated) refuse('BOT_NATIVE_CORRECTION_UNAVAILABLE');
    return withRoot(sessionId, async (current) => {
      const { work, project } = current;
      const placement = await placementFor(current);
      if (!placement.main) refuse('BOT_WORK_SCOPE_MISMATCH');
      const request = { project: { id: project.id, path: project.path },
        owner: { kind: 'native-session' as const, botId: work.botId, sessionId } };
      const bot = await assertSplitNativeCheckout({ options, read: (id) => records.read({ sessionId: id }),
        isCreating: () => false }, request, placement.main);
      const capture = nativeWorkCorrectionCaptureSchema.parse({
        ...request, sourceDirectory: placement.sourceDirectory, spacePath: placement.capture.directory,
        association: { spaceId: placement.capture.spaceId, source: placement.source },
      });
      return { capture, configuration: structuredClone(bot.proof ?? null), providerID: placement.providerID };
    }, artifactProjectFor);
  };
  const captureCurrent = async (sessionId: string): Promise<NativeWorkCorrectionCapture> =>
    (await captureProofCurrent(sessionId)).capture;
  const withArtifactReadAdmission = <Result>(sessionId: string, operation: (current: ReadCurrent) => Promise<Result>) =>
    withRoot(sessionId, async (current) => {
      const { work, bot } = current;
      if (bot.id !== work.botId) refuse('BOT_WORK_SCOPE_MISMATCH');
      const placement = await placementFor(current);
      const main = placement.main;
      if (main && (main.capture.botId !== work.botId || main.capture.session.sessionId !== work.mainSessionId
        || work.parentSessionId !== work.mainSessionId) || options.separated && !main) refuse('BOT_WORK_SCOPE_MISMATCH');
      return operation({ work, bot, placement, assertOriginAuthor: async () => {
        if (options.separated) {
          if (!main) refuse('BOT_WORK_SCOPE_MISMATCH');
          await splitWorkProjectAdmission(options, main, {
            id: work.projectId, path: work.space.hostDirectory, isolated: true,
          })(work.botId, work.projectId);
        } else if (main) refuse('BOT_WORK_SCOPE_MISMATCH');
      } });
    }, artifactProjectFor);
  return { withCorrectionAdmission, withArtifactReadAdmission, captureCurrent, captureProofCurrent };
}
