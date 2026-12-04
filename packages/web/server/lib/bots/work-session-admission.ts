import { OpenChamberControlError } from '../openchamber-control/error.js';
import type { createBotAdapterState } from './adapter-state.js';
import type { BotDefinition } from './config.js';
import type { NativeWorkProofAdmission } from './native-work-proof.js';
import type { BotWorkSessionBinding, createBotWorkSessions } from './work-sessions.js';
import type { BotWorkNativeCorrectionCapture } from './work-space-placement.js';

type Options = Pick<Parameters<typeof createBotWorkSessions>[0], 'separated' | 'assertStarted' | 'spacePlacement'>;
type Records = Pick<ReturnType<typeof createBotAdapterState<BotWorkSessionBinding>>, 'own' | 'read'>;
type ProjectAccess = {
  readonly project: { readonly id: string; readonly path: string };
  readonly bot: BotDefinition;
};
type Root = ProjectAccess & {
  readonly work: BotWorkSessionBinding & { readonly space: NonNullable<BotWorkSessionBinding['space']> };
};
type ReadCurrent = Pick<Root, 'work' | 'bot'> & { readonly placement: BotWorkNativeCorrectionCapture };

function refuse(code: string): never {
  throw new OpenChamberControlError('This Bot session cannot control that work.', 403, { code });
}

export function createBotWorkAdmission(options: Options, records: Records,
  projectFor: (botId: string, projectId: string) => Promise<ProjectAccess>) {
  const withRoot = <Result>(sessionId: string, operation: (current: Root) => Promise<Result>) =>
    records.own({ sessionId }, async () => {
      options.assertStarted();
      if (options.separated) refuse('BOT_NATIVE_CORRECTION_UNAVAILABLE');
      const work = await records.read({ sessionId });
      if (!work?.space || work.role !== 'work' || work.sessionId !== sessionId
        || work.space.rootSessionId !== sessionId) refuse('BOT_WORK_SCOPE_MISMATCH');
      const current = await projectFor(work.botId, work.projectId);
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
  const withCorrectionAdmission: NativeWorkProofAdmission['withCurrent'] = (sessionId, operation) =>
    withRoot(sessionId, async (current) => {
      const { bot, work, project } = current;
      const access = bot.projects[project.id];
      if (access !== 'pr' && access !== 'merge') refuse('BOT_PROJECT_ACCESS_REQUIRED');
      const placement = await placementFor(current);
      return operation({ local: true, bot, work, placement, proof: bot.proof });
    });
  const withArtifactReadAdmission = <Result>(sessionId: string, operation: (current: ReadCurrent) => Promise<Result>) =>
    withRoot(sessionId, async (current) => {
      if (current.bot.id !== current.work.botId) refuse('BOT_WORK_SCOPE_MISMATCH');
      return operation({ work: current.work, bot: current.bot, placement: await placementFor(current) });
    });
  return { withCorrectionAdmission, withArtifactReadAdmission };
}
