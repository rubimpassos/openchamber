import { z } from 'zod';
import type { createCodeOut } from './code-out.js';
import { SpaceError } from './errors.js';
import type { NativeSpaceExportCapture, NativeSpaceExport, NativeSpaceCheckpoint } from './journey-contracts.js';
import type { SpaceRecord } from './space-records.js';
import { nativeBotCheckoutSourceSchema, sameTransferSource } from './transfer-bundle.js';

type JourneyRepository = {
  readonly space: { readonly purpose: string; readonly projectDirectory: string | null; readonly machine: string | null };
  readonly record: SpaceRecord | null;
  readonly repository: string;
  readonly spacePath: string | null;
  readonly source: SpaceRecord['source'] | undefined;
  readonly trustedMigrationPath: SpaceRecord['trustedMigrationPath'] | undefined;
};
type Exclusive = <Result>(spaceId: string, work: () => Promise<Result>, operation?: 'mutation' | 'preview') => Promise<Result>;

const nativeExportAssociationSchema = z.object({
  association: z.object({ spaceId: z.string().regex(/^[a-f0-9]{12}$/), source: nativeBotCheckoutSourceSchema }).strict(),
});
const nativeCheckpointReceiptSchema = nativeExportAssociationSchema.extend({ parent: z.string() });

export function createJourneyCodeOut(
  codeOut: ReturnType<typeof createCodeOut>,
  requireRepository: (spaceId: string) => Promise<JourneyRepository>,
  exclusive: Exclusive,
) {
  const bringOut = async (spaceId: string, capture?: NativeSpaceExportCapture, checkpoint?: { readonly parent: string }) => {
    const { space, record, repository, spacePath, source, trustedMigrationPath } = await requireRepository(spaceId);
    if (capture && (!record?.repository || !record.spacePath || source?.kind !== 'native-bot-checkout'
      || space.purpose !== 'general' || space.projectDirectory !== capture.source.projectDirectory
      || repository !== capture.sourceDirectory || record.spacePath !== capture.spacePath
      || repository === capture.source.projectDirectory || trustedMigrationPath !== undefined
      || !sameTransferSource(source, capture.source))) {
      throw new SpaceError('agent_source_mismatch', 'The recorded native Space source does not match its private capture.');
    }
    if (checkpoint && space.machine !== null) {
      throw new SpaceError('native_checkpoint_unavailable', 'Native checkpoints require a Space on this server.');
    }
    const input = { repository, spaceId, source, trustedMigrationPath };
    const brought = checkpoint
      ? await codeOut.snapshotNativeCheckpoint({ ...input, spacePath, source: nativeBotCheckoutSourceSchema.parse(source), parent: checkpoint.parent })
      : await codeOut.bringCodeOut({ ...input, spacePath });
    return { input, brought };
  };

  const snapshotNativeCheckpoint: NativeSpaceCheckpoint = (input) => {
    const capture = Object.freeze({ ...input, source: Object.freeze(nativeBotCheckoutSourceSchema.parse(input.source)) });
    return exclusive(capture.spaceId, async () => {
      const { brought } = await bringOut(capture.spaceId, capture, { parent: capture.parent });
      const { association, parent } = nativeCheckpointReceiptSchema.parse(brought);
      if (parent !== capture.parent || association.spaceId !== capture.spaceId || !sameTransferSource(association.source, capture.source)) {
        throw new SpaceError('agent_source_mismatch', 'The checkpoint does not match its private capture.');
      }
      return { ...brought, parent, association };
    }, 'preview');
  };

  const exportNativeResult: NativeSpaceExport = (input) => {
    const capture = Object.freeze({ ...input, source: Object.freeze(nativeBotCheckoutSourceSchema.parse(input.source)) });
    return exclusive(capture.spaceId, async () => {
      const { brought } = await bringOut(capture.spaceId, capture);
      const { association } = nativeExportAssociationSchema.parse(brought);
      if (association.spaceId !== capture.spaceId || !sameTransferSource(association.source, capture.source)) {
        throw new SpaceError('agent_source_mismatch', 'The exported native result does not match its private capture.');
      }
      return { ...brought, association };
    }, 'preview');
  };

  return { bringOut, snapshotNativeCheckpoint, exportNativeResult };
}
