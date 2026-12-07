import { z } from 'zod';
import type { ReadTransferProjectSettings } from '../agent-server/registered-transfer-project.js';
import type { NativeSpaceExport, NativeSpaceExportCapture } from '../spaces/journey.js';
import { sameTransferSource } from '../spaces/transfer-bundle.js';
import { createBotAdapterState } from './adapter-state.js';
import type { BotDefinition } from './config.js';
import { createLocalNativeWorkCorrectionBackend, nativeWorkCorrectionCaptureSchema as captureSchema,
  refuseNativeCorrection as refuse } from './native-work-correction-backend.js';
import type { NativeWorkCorrectionBackend, NativeWorkCorrectionCapture as Capture,
  NativeWorkCorrectionLocalOptions } from './native-work-correction-backend.js';
import { nativeAssociationSchema } from './production-worktree-contracts.js';
import type { CheckoutSnapshot } from './production-worktree-contracts.js';
import { sha, text } from './services/contracts.js';
import type { BotWorkSessionBinding } from './work-sessions.js';
import type { BotWorkSpaceBinding } from './work-space-placement.js';

export type { NativeWorkCorrectionBackend, NativeWorkCorrectionCapture,
  NativeWorkCorrectionCheckpoint } from './native-work-correction-backend.js';
export type NativeWorkCorrectionCurrent = {
  readonly local: boolean;
  readonly bot: Pick<BotDefinition, 'id' | 'enabled' | 'projects'>;
  readonly work: BotWorkSessionBinding;
  readonly placement: BotWorkSpaceBinding;
};
export type NativeWorkCorrectionAdmission = {
  readonly readSettings: ReadTransferProjectSettings;
  readonly withCurrent: <Result>(sessionId: string,
    operation: (current: NativeWorkCorrectionCurrent) => Promise<Result>) => Promise<Result>;
};
export type NativeWorkCorrectionOperation = (sessionId: string) => Promise<{
  readonly resultSha: string;
  readonly association: z.output<typeof nativeAssociationSchema>;
  readonly snapshot: CheckoutSnapshot;
}>;
const phaseSchema = z.enum(['regression', 'fix']);
type Phase = z.output<typeof phaseSchema>;
export type NativeWorkCheckpointExport = (request: NativeSpaceExportCapture & {
  readonly phase: Phase; readonly parentSha: string;
}) => ReturnType<NativeSpaceExport>;
export type NativeWorkCheckpointOperation = (sessionId: string, phase: Phase) => Promise<{
  readonly phase: Phase; readonly parentSha: string; readonly resultSha: string;
  readonly association: z.output<typeof nativeAssociationSchema>;
}>;
type Options = {
  readonly dataDir: string;
  readonly exportCheckpoint?: NativeWorkCheckpointExport | null;
} & (NativeWorkCorrectionLocalOptions & { readonly backend?: never; readonly exportResult: NativeSpaceExport } | {
  readonly backend: NativeWorkCorrectionBackend;
  readonly exportResult?: NativeSpaceExport;
  readonly admission?: never;
  readonly checkouts?: never;
});
const exportingSchema = z.object({ version: z.literal(1), capture: captureSchema, state: z.literal('exporting') }).strict();
const candidateSchema = exportingSchema.extend({ state: z.literal('candidate'), resultSha: sha });
const checkpointFields = { version: z.literal(2), capture: captureSchema, startSha: sha };
const checkpointSchema = z.discriminatedUnion('state', [
  z.object({ ...checkpointFields, state: z.literal('regression-exporting') }).strict(),
  z.object({ ...checkpointFields, state: z.literal('regression'), regressionSha: sha }).strict(),
  z.object({ ...checkpointFields, state: z.literal('fix-exporting'), regressionSha: sha }).strict(),
  z.object({ ...checkpointFields, state: z.literal('candidate'), regressionSha: sha, resultSha: sha }).strict(),
]).readonly();
const recordSchema = z.union([z.discriminatedUnion('state', [exportingSchema, candidateSchema]), checkpointSchema]).readonly();
const receiptSchema = z.object({ result: sha, association: nativeAssociationSchema });

export function createNativeWorkCorrection(options: Options): NativeWorkCorrectionOperation & {
  readonly checkpoint: NativeWorkCheckpointOperation;
  readonly readSealedCandidate: (request: { readonly sessionId: string; readonly resultSha: string }) => ReturnType<NativeWorkCorrectionOperation>;
} {
  const records = createBotAdapterState({ dataDir: options.dataDir, name: 'native-work-correction', schema: recordSchema });
  const backend = options.backend ?? createLocalNativeWorkCorrectionBackend(options);
  const captureCurrent = async (sessionId: string) => captureSchema.parse(await backend.captureCurrent(sessionId));
  const assertCurrent = async (capture: Capture) => {
    if (JSON.stringify(await captureCurrent(capture.owner.sessionId)) !== JSON.stringify(capture)) refuse('BOT_WORK_SCOPE_MISMATCH');
  };
  const inspectCurrent = async (capture: Capture) => {
    await backend.resolve(capture);
    return backend.inspect(capture, () => assertCurrent(capture));
  };
  const verifyCheckpoint = async (record: z.output<typeof checkpointSchema>, expected: {
    readonly resultSha: string; readonly parentSha: string;
  }) => backend.verifyCheckpoint({
    capture: record.capture, startSha: record.startSha,
    regressionSha: 'regressionSha' in record ? record.regressionSha : expected.resultSha,
    ...expected,
  }, () => assertCurrent(record.capture));
  const checkpoint: NativeWorkCheckpointOperation = async (input, requestedPhase) => {
    const sessionId = text.parse(input);
    const phase = phaseSchema.parse(requestedPhase);
    if (!options.exportCheckpoint) refuse('BOT_NATIVE_CHECKPOINT_UNAVAILABLE');
    const exportCheckpoint = options.exportCheckpoint;
    const key = { sessionId };
    return records.own(key, async () => {
      const capture = await captureCurrent(sessionId);
      const exportPhase = async (parentSha: string) => {
        await assertCurrent(capture);
        const receipt = receiptSchema.parse(await exportCheckpoint(Object.freeze({
          sourceDirectory: capture.sourceDirectory, spaceId: capture.association.spaceId,
          spacePath: capture.spacePath, source: capture.association.source, phase, parentSha,
        })));
        if (receipt.association.spaceId !== capture.association.spaceId
          || !sameTransferSource(receipt.association.source, capture.association.source)) refuse('BOT_WORK_SCOPE_MISMATCH');
        return receipt.result;
      };
      let record = await records.read(key);
      if (record && JSON.stringify(record.capture) !== JSON.stringify(capture)) refuse('BOT_WORK_SCOPE_MISMATCH');
      if (record?.version === 1) refuse('BOT_NATIVE_CHECKPOINT_CONFLICT');
      if (!record) {
        if (phase !== 'regression') refuse('BOT_NATIVE_CHECKPOINT_ORDER');
        const snapshot = await inspectCurrent(capture);
        const startSha = await backend.readStart(capture);
        if (snapshot.headSha !== startSha) refuse('BOT_GIT_HEAD_CHANGED');
        await assertCurrent(capture);
        record = await records.write(key, { version: 2, capture, startSha, state: 'regression-exporting' });
        const resultSha = await exportPhase(startSha);
        await verifyCheckpoint(checkpointSchema.parse(record), { resultSha, parentSha: startSha });
        await records.write(key, { ...record, state: 'regression', regressionSha: resultSha });
        return Object.freeze({ phase, parentSha: startSha, resultSha, association: capture.association });
      }
      switch (record.state) {
        case 'regression-exporting':
        case 'fix-exporting': return refuse('BOT_NATIVE_CORRECTION_EXPORT_UNSETTLED');
        case 'regression': {
          await verifyCheckpoint(record, { resultSha: record.regressionSha, parentSha: record.startSha });
          const snapshot = await inspectCurrent(capture);
          if (phase === 'regression') return Object.freeze({ phase, parentSha: record.startSha,
            resultSha: record.regressionSha, association: record.capture.association });
          if (snapshot.headSha !== record.startSha) refuse('BOT_GIT_HEAD_CHANGED');
          await assertCurrent(capture);
          const pending = checkpointSchema.parse(await records.write(key, { ...record, state: 'fix-exporting' }));
          const resultSha = await exportPhase(record.regressionSha);
          await verifyCheckpoint(pending, { resultSha, parentSha: record.regressionSha });
          await records.write(key, { ...record, state: 'candidate', resultSha });
          return Object.freeze({ phase, parentSha: record.regressionSha, resultSha, association: record.capture.association });
        }
        case 'candidate':
          await verifyCheckpoint(record, { resultSha: record.resultSha, parentSha: record.regressionSha });
          await inspectCurrent(capture);
          break;
        default:
          record satisfies never;
          return refuse('BOT_NATIVE_CHECKPOINT_UNAVAILABLE');
      }
      return Object.freeze({ phase, parentSha: phase === 'regression' ? record.startSha : record.regressionSha,
        resultSha: phase === 'regression' ? record.regressionSha : record.resultSha, association: record.capture.association });
    });
  };
  const correct: NativeWorkCorrectionOperation = async (input) => {
    const sessionId = text.parse(input);
    const key = { sessionId };
    return records.own(key, async () => {
      const capture = await captureCurrent(sessionId);
      let record = await records.read(key);
      if (record && JSON.stringify(record.capture) !== JSON.stringify(capture)) refuse('BOT_WORK_SCOPE_MISMATCH');
      if (!record) {
        const exportResult = options.exportResult;
        if (!exportResult) return refuse('BOT_NATIVE_CORRECTION_UNAVAILABLE');
        await backend.resolve(capture);
        await assertCurrent(capture);
        await records.write(key, { version: 1, capture, state: 'exporting' });
        const exported = await exportResult({ sourceDirectory: capture.sourceDirectory,
          spaceId: capture.association.spaceId, spacePath: capture.spacePath, source: capture.association.source });
        record = await records.write(key, { version: 1, capture, state: 'candidate', resultSha: exported.result });
      }
      if (record.version === 1 && !options.exportResult) refuse('BOT_NATIVE_CORRECTION_UNAVAILABLE');
      switch (record.state) {
        case 'exporting': return refuse('BOT_NATIVE_CORRECTION_EXPORT_UNSETTLED');
        case 'regression-exporting':
        case 'regression':
        case 'fix-exporting': return refuse('BOT_NATIVE_CHECKPOINT_INCOMPLETE');
        case 'candidate':
          if (record.version === 2) await verifyCheckpoint(record, { resultSha: record.resultSha, parentSha: record.regressionSha });
          break;
        default:
          record satisfies never;
          return refuse('BOT_NATIVE_CORRECTION_UNAVAILABLE');
      }
      const admission = () => assertCurrent(capture);
      const adopted = await backend.adoptIsolated({ ...capture, resultSha: record.resultSha }, admission);
      if (adopted.headSha !== record.resultSha) refuse('BOT_GIT_HEAD_CHANGED');
      const snapshot = await backend.inspect(capture, admission);
      if (snapshot.headSha !== record.resultSha) refuse('BOT_GIT_HEAD_CHANGED');
      return { resultSha: record.resultSha, association: capture.association, snapshot };
    });
  };
  const readSealedCandidate = async (request: { readonly sessionId: string; readonly resultSha: string }) => {
    const sessionId = text.parse(request.sessionId);
    const resultSha = sha.parse(request.resultSha);
    return records.own({ sessionId }, async () => {
      const capture = await captureCurrent(sessionId);
      const record = await records.read({ sessionId });
      if (!record || record.version !== 2 || record.state !== 'candidate') refuse('BOT_NATIVE_SEALED_CANDIDATE_REQUIRED');
      if (JSON.stringify(record.capture) !== JSON.stringify(capture)) refuse('BOT_WORK_SCOPE_MISMATCH');
      if (record.resultSha !== resultSha) refuse('BOT_NATIVE_SEALED_CANDIDATE_CHANGED');
      await verifyCheckpoint(record, { resultSha, parentSha: record.regressionSha });
      const snapshot = await inspectCurrent(capture);
      if (snapshot.headSha !== resultSha || snapshot.testSha !== record.regressionSha || snapshot.fixSha !== resultSha) {
        refuse('BOT_NATIVE_SEALED_CANDIDATE_NOT_ADOPTED');
      }
      await assertCurrent(capture);
      return Object.freeze({ resultSha, association: record.capture.association, snapshot });
    });
  };
  return Object.assign(correct, { checkpoint, readSealedCandidate });
}
