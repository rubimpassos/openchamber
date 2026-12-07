import { z } from 'zod';
import { createAgentSpaceTransfer } from '../agent-server/space-transfer.js';
import { registeredTransferDirectorySchema, registeredTransferProject } from '../agent-server/registered-transfer-project.js';
import { nativeBotCheckoutSourceSchema, sameTransferSource, transferCaps } from '../spaces/transfer-bundle.js';
import type { NativeWorkCorrectionAdmission } from './native-work-correction.js';
import { nativeAssociationSchema, nativeCheckoutOwnerKeySchema } from './production-worktree-contracts.js';
import type { CheckoutSnapshot, NativeCheckoutOwner } from './production-worktree-contracts.js';
import { botGit } from './production-git.js';
import { readRegressionFiles } from './production-worktree-snapshot.js';
import { BotServiceError, sha, text } from './services/contracts.js';

export const nativeWorkCorrectionCaptureSchema = z.object({
  project: z.object({ id: text, path: registeredTransferDirectorySchema }).strict().readonly(),
  owner: nativeCheckoutOwnerKeySchema.readonly(),
  sourceDirectory: registeredTransferDirectorySchema,
  spacePath: text,
  association: nativeAssociationSchema.extend({ source: nativeBotCheckoutSourceSchema.readonly() }).readonly(),
}).strict().readonly();
export type NativeWorkCorrectionCapture = z.output<typeof nativeWorkCorrectionCaptureSchema>;
export type NativeWorkCorrectionCheckpoint = {
  readonly capture: NativeWorkCorrectionCapture;
  readonly startSha: string;
  readonly regressionSha: string;
  readonly resultSha: string;
  readonly parentSha: string;
};
type AssertCurrent = () => Promise<void>;
export type NativeWorkCorrectionBackend = {
  readonly captureCurrent: (sessionId: string) => Promise<NativeWorkCorrectionCapture>;
  readonly resolve: (capture: NativeWorkCorrectionCapture) => Promise<void>;
  readonly readStart: (capture: NativeWorkCorrectionCapture) => Promise<string>;
  readonly verifyCheckpoint: (request: NativeWorkCorrectionCheckpoint, assertCurrent: AssertCurrent) => Promise<void>;
  readonly inspect: (capture: NativeWorkCorrectionCapture, assertCurrent: AssertCurrent) => Promise<CheckoutSnapshot>;
  readonly adoptIsolated: (request: NativeWorkCorrectionCapture & { readonly resultSha: string },
    assertCurrent: AssertCurrent) => Promise<{ readonly headSha: string }>;
};
export type NativeWorkCorrectionLocalOptions = {
  readonly dataDir: string;
  readonly admission: NativeWorkCorrectionAdmission;
  readonly checkouts: Pick<NativeCheckoutOwner, 'resolve' | 'adoptIsolated' | 'inspect'>;
};

export function refuseNativeCorrection(code: string): never {
  throw new BotServiceError(code, 'Native work correction is unavailable. Retained candidates and checkout files require explicit resolution.');
}

export function createLocalNativeWorkCorrectionBackend(options: NativeWorkCorrectionLocalOptions): NativeWorkCorrectionBackend {
  const captureCurrent = (sessionId: string) => options.admission.withCurrent(sessionId, async ({ local, bot, work, placement }) => {
    if (!local) refuseNativeCorrection('BOT_NATIVE_CORRECTION_UNAVAILABLE');
    const access = bot.projects[work.projectId];
    if (!bot.enabled || !Object.hasOwn(bot.projects, work.projectId) || access !== 'pr' && access !== 'merge') {
      refuseNativeCorrection('BOT_PROJECT_ACCESS_REQUIRED');
    }
    if (work.role !== 'work' || work.sessionId !== sessionId || !work.space || work.space.rootSessionId !== sessionId
      || bot.id !== work.botId || placement.state !== 'ready' || placement.source.kind !== 'native-bot-checkout'
      || placement.rootSessionId !== sessionId || placement.botId !== work.botId || placement.projectId !== work.projectId
      || placement.hostDirectory !== work.space.hostDirectory || placement.capture.spaceId !== work.space.spaceId
      || placement.capture.directory !== work.directory || !placement.sourceDirectory
      || placement.sourceDirectory === placement.hostDirectory) refuseNativeCorrection('BOT_WORK_SCOPE_MISMATCH');
    const project = await registeredTransferProject(work.space.hostDirectory, options.admission.readSettings);
    if (project.id !== work.projectId || project.directory !== work.space.hostDirectory
      || !sameTransferSource(placement.source, { kind: 'native-bot-checkout', projectDirectory: project.directory,
        projectId: work.projectId, botId: work.botId, sessionId })) refuseNativeCorrection('BOT_WORK_SCOPE_MISMATCH');
    return nativeWorkCorrectionCaptureSchema.parse({
      project: { id: work.projectId, path: project.directory },
      owner: { kind: 'native-session', botId: work.botId, sessionId },
      sourceDirectory: placement.sourceDirectory, spacePath: placement.capture.directory,
      association: { spaceId: placement.capture.spaceId, source: placement.source },
    });
  });
  const readStart = async (capture: NativeWorkCorrectionCapture) => {
    const transfer = createAgentSpaceTransfer({ dataDir: options.dataDir, caps: transferCaps() });
    const metadata = await transfer.readSnapshot(capture.sourceDirectory, capture.association.spaceId, undefined, capture.association.source);
    return sha.parse(metadata.start);
  };
  return {
    captureCurrent,
    resolve: async (capture) => {
      const checkout = await options.checkouts.resolve(capture);
      if (!checkout || checkout.directory !== capture.sourceDirectory) refuseNativeCorrection('BOT_WORK_SCOPE_MISMATCH');
    },
    readStart,
    verifyCheckpoint: async ({ capture, startSha, regressionSha, resultSha, parentSha }, assertCurrent) => {
      if (await readStart(capture) !== startSha
        || (await botGit(capture.sourceDirectory, ['rev-parse', `refs/openchamber/spaces/${capture.association.spaceId}/result`])).trim() !== resultSha) {
        refuseNativeCorrection('BOT_ISOLATED_RESULT_NOT_PROMOTED');
      }
      if ((await botGit(capture.sourceDirectory, ['rev-list', '--parents', '-n', '1', resultSha])).trim() !== `${resultSha} ${parentSha}`) {
        refuseNativeCorrection('BOT_NATIVE_CHECKPOINT_ORDER');
      }
      if (!(await readRegressionFiles(capture.sourceDirectory, { testSha: regressionSha, fixSha: resultSha, parentSha: startSha })).length) {
        refuseNativeCorrection('BOT_NATIVE_CHECKPOINT_REGRESSION_INVALID');
      }
      await assertCurrent();
    },
    inspect: (capture, assertCurrent) => options.checkouts.inspect(capture,
      { readSettings: options.admission.readSettings, assertCurrent }),
    adoptIsolated: (request, assertCurrent) => options.checkouts.adoptIsolated(request,
      { readSettings: options.admission.readSettings, assertCurrent }),
  };
}
