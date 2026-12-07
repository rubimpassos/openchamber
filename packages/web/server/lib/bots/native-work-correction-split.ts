import { createAgentBotNativeCheckouts } from '../agent-server/bot-service-native-checkout.js';
import type { BotUpstream } from '../agent-server/bot-services.types.js';
import type { createAgentSnapshotReader } from '../spaces/agent-code-transfer.js';
import { startRef } from '../spaces/code-transfer.js';
import { sameTransferSource } from '../spaces/transfer-bundle.js';
import { isFunction } from '../shared/guards.js';
import { nativeWorkCorrectionCaptureSchema, refuseNativeCorrection as refuse } from './native-work-correction-backend.js';
import type { NativeWorkCorrectionBackend, NativeWorkCorrectionCapture } from './native-work-correction-backend.js';
import { sha, text } from './services/contracts.js';

export type NativeWorkCorrectionSplitOptions = {
  readonly upstream: BotUpstream;
  readonly captureCurrent: NativeWorkCorrectionBackend['captureCurrent'];
  readonly readSnapshot: ReturnType<typeof createAgentSnapshotReader>;
};
type AssertCurrent = Parameters<NativeWorkCorrectionBackend['inspect']>[1];

export function createSplitNativeWorkCorrectionBackend({
  upstream, captureCurrent: admittedCapture, readSnapshot,
}: NativeWorkCorrectionSplitOptions): NativeWorkCorrectionBackend {
  if (!isFunction(admittedCapture) || !isFunction(readSnapshot)) throw new TypeError('Split correction requires current admission and a snapshot reader');
  const captureOf = (input: NativeWorkCorrectionCapture) => {
    const capture = nativeWorkCorrectionCaptureSchema.parse(input);
    if (capture.sourceDirectory === capture.project.path
      || !sameTransferSource(capture.association.source, { kind: 'native-bot-checkout', projectDirectory: capture.project.path,
        projectId: capture.project.id, botId: capture.owner.botId, sessionId: capture.owner.sessionId })) refuse('BOT_WORK_SCOPE_MISMATCH');
    return capture;
  };
  const captureCurrent = async (input: string) => {
    const sessionId = text.parse(input);
    const capture = captureOf(await admittedCapture(sessionId));
    if (capture.owner.sessionId !== sessionId) refuse('BOT_WORK_SCOPE_MISMATCH');
    return capture;
  };
  const assertCapture = async (capture: NativeWorkCorrectionCapture) => {
    if (JSON.stringify(await captureCurrent(capture.owner.sessionId)) !== JSON.stringify(capture)) refuse('BOT_WORK_SCOPE_MISMATCH');
  };
  const forOperation = (capture: NativeWorkCorrectionCapture, assertCurrent: AssertCurrent) => {
    if (!isFunction(assertCurrent)) throw new TypeError('Correction operations require current ledger admission');
    return createAgentBotNativeCheckouts(upstream, { assertCurrent: async () => {
      await assertCapture(capture);
      await assertCurrent();
    } });
  };
  return Object.freeze({
    captureCurrent,
    resolve: async (input) => {
      const capture = captureOf(input);
      const checkouts = createAgentBotNativeCheckouts(upstream, { assertCurrent: () => assertCapture(capture) });
      const checkout = await checkouts.resolve(capture);
      if (!checkout || checkout.directory !== capture.sourceDirectory
        || !sameTransferSource(checkout.source, capture.association.source)) refuse('BOT_WORK_SCOPE_MISMATCH');
      await assertCapture(capture);
    },
    readStart: async (input) => {
      const capture = captureOf(input);
      await assertCapture(capture);
      const metadata = await readSnapshot({ repository: capture.sourceDirectory,
        spaceId: capture.association.spaceId, source: capture.association.source });
      if (!metadata.source || !sameTransferSource(metadata.source, capture.association.source)
        || metadata.directory !== capture.sourceDirectory || metadata.ref !== startRef(capture.association.spaceId)) refuse('BOT_WORK_SCOPE_MISMATCH');
      const start = sha.parse(metadata.start);
      await assertCapture(capture);
      return start;
    },
    verifyCheckpoint: async (input, assertCurrent) => {
      const capture = captureOf(input.capture);
      await forOperation(capture, assertCurrent).readCheckpoint({
        project: capture.project, owner: capture.owner,
        checkpoint: { spaceId: capture.association.spaceId, startSha: input.startSha, regressionSha: input.regressionSha,
          resultSha: input.resultSha, parentSha: input.parentSha },
      });
    },
    inspect: (input, assertCurrent) => {
      const capture = captureOf(input);
      return forOperation(capture, assertCurrent).inspect({ project: capture.project, owner: capture.owner, association: capture.association });
    },
    adoptIsolated: (input, assertCurrent) => {
      const { resultSha, ...inputCapture } = input;
      const capture = captureOf(inputCapture);
      return forOperation(capture, assertCurrent).adoptIsolated({
        project: capture.project, owner: capture.owner, association: capture.association, resultSha,
      });
    },
  } satisfies NativeWorkCorrectionBackend);
}
