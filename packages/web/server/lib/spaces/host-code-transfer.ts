import { createAgentSpaceTransfer } from '../agent-server/space-transfer.js';
import { createCodeIn } from './code-in.js';
import type { CodeInOptions, TransferOwner } from './code-in.js';
import { createCodeOut } from './code-out.js';
import type { CodeOutOptions, CodeOutSummary, NativeCheckpointRequest } from './code-out-contracts.js';
import { spaceRefPrefix, withTransferErrorDetails } from './code-transfer.js';
import { SpaceError } from './errors.js';
import { failureProperty } from './failure.js';
import { requireSpaceId } from './labels.js';
import { spaceProjectPath } from './layout.js';
import { createSpaceRecords } from './space-records.js';
import { bundleFailure, nativeBotCheckoutSourceSchema, sameTransferSource, transferCaps } from './transfer-bundle.js';
import type { NativeBotCheckoutSource } from './transfer-bundle.js';

export type NativeTransferSourceResolver = (source: NativeBotCheckoutSource) => Promise<string>;
type SpaceCodeTransferOptions = CodeInOptions & CodeOutOptions & {
  readonly dataDir: string;
  readonly resolveNativeTransferSource?: NativeTransferSourceResolver | undefined;
};
type SourceRequest = TransferOwner & { readonly repository: string; readonly spaceId?: string };
type NativeTransferSummary = CodeOutSummary & {
  readonly association?: { readonly spaceId: string; readonly source: NativeBotCheckoutSource };
};

export function createSpaceCodeTransfer(options: SpaceCodeTransferOptions) {
  if (options.upstream) return { codeIn: createCodeIn(options), codeOut: createCodeOut(options) };
  if (options.git === null) throw bundleFailure('agent_project_transfer_unavailable');
  const codeIn = createCodeIn({ ...options, upstream: false });
  const records = createSpaceRecords({ dataDir: options.dataDir });
  const transfer = createAgentSpaceTransfer({ dataDir: options.dataDir, caps: transferCaps(options.environment),
    git: options.git, resolveGitPath: () => options.gitPath ?? 'git', environment: options.environment });

  const sourceOf = async (input: SourceRequest): Promise<NativeBotCheckoutSource | null> => {
    const spaceId = input.spaceId === undefined ? undefined : requireSpaceId(input.spaceId);
    const snapshot = spaceId === undefined ? null : await transfer.readMetadata(spaceId);
    const saved = spaceId === undefined ? null : records.read(spaceId);
    const recorded = saved?.record;
    const source = input.source ?? recorded?.source ?? snapshot?.source;
    switch (source?.kind) {
      case undefined:
      case 'project':
      case 'bot-checkout':
        if (recorded?.source?.kind === 'native-bot-checkout' || snapshot?.source?.kind === 'native-bot-checkout') {
          throw bundleFailure('agent_source_mismatch');
        }
        return null;
      case 'native-bot-checkout': break;
      default:
        source satisfies never;
        throw bundleFailure('agent_source_mismatch');
    }
    const checked = nativeBotCheckoutSourceSchema.safeParse(source);
    if (!checked.success || input.trustedMigrationPath !== undefined || saved?.status === 'unreadable'
      || recorded && (!recorded.source || !sameTransferSource(recorded.source, checked.data) || recorded.repository !== input.repository)
      || snapshot && (!snapshot.source || !sameTransferSource(snapshot.source, checked.data) || snapshot.directory !== input.repository)) {
      throw bundleFailure('agent_source_mismatch');
    }
    if (!options.resolveNativeTransferSource) throw bundleFailure('agent_source_unavailable');
    const directory = await options.resolveNativeTransferSource(checked.data);
    if (directory !== input.repository || directory === checked.data.projectDirectory) throw bundleFailure('agent_source_mismatch');
    return checked.data;
  };
  const associated = async (input: SourceRequest & { readonly spaceId: string }) => {
    const source = await sourceOf(input);
    return source ? { source, metadata: await transfer.readSnapshot(input.repository, input.spaceId, undefined, source) } : null;
  };
  const codeOut = createCodeOut({ ...options, upstream: false, checkpointStart: async (input) => {
    const binding = await associated(input);
    if (!binding || input.spacePath !== spaceProjectPath(input.spaceId, binding.metadata.repository)) {
      throw bundleFailure('agent_source_mismatch');
    }
    return binding.metadata.start;
  } });

  return {
    codeIn: {
      ...codeIn,
      captureTransferSource: async (input: SourceRequest): Promise<Pick<TransferOwner, 'trustedMigrationPath'>> => {
        await sourceOf(input);
        return {};
      },
      takeSnapshot: async (input: Parameters<typeof codeIn.takeSnapshot>[0]) => {
        const source = await sourceOf(input);
        return source ? transfer.snapshot(input.repository, input.spaceId, input.mode, source) : codeIn.takeSnapshot(input);
      },
      bringCodeIn: async (input: Parameters<typeof codeIn.bringCodeIn>[0]) => {
        const source = await sourceOf(input);
        if (!source) return codeIn.bringCodeIn(input);
        const metadata = await transfer.snapshot(input.repository, input.spaceId, input.mode ?? 'uncommitted', source);
        try {
          return await createCodeIn({ ...options, upstream: false, snapshotSource: async () => metadata }).bringCodeIn(input);
        } catch (error) {
          let refsRemoved = false;
          try {
            await codeIn.removeSpaceRefs(input);
            refsRemoved = true;
            await transfer.forgetSnapshot(input.spaceId);
          } catch (cleanup) {
            if (!(error instanceof SpaceError)) throw error;
            error.details = withTransferErrorDetails(error.details, {
              ...(refsRemoved ? { snapshotNotRemoved: true } : { refNotRemoved: `${spaceRefPrefix(input.spaceId)}start` }),
              cleanupCode: failureProperty(cleanup, 'code'),
            });
          }
          throw error;
        }
      },
      sendHistory: async (input: Parameters<typeof codeIn.sendHistory>[0]) => {
        const binding = await associated(input);
        if (binding && (binding.metadata.base !== input.base || spaceProjectPath(input.spaceId, binding.metadata.repository) !== input.spacePath)) {
          throw bundleFailure('agent_source_mismatch');
        }
        return codeIn.sendHistory(input);
      },
      removeSpaceRefs: async (input: Parameters<typeof codeIn.removeSpaceRefs>[0]) => {
        const source = await sourceOf(input);
        return source ? transfer.removeRefs(input.repository, input.spaceId, source) : codeIn.removeSpaceRefs(input);
      },
    },
    codeOut: {
      snapshotNativeCheckpoint: async (input: NativeCheckpointRequest) => {
        const parsed = nativeBotCheckoutSourceSchema.safeParse(input.source);
        if (!parsed.success) throw bundleFailure('agent_source_mismatch');
        const request = Object.freeze({ ...input, source: Object.freeze(parsed.data) });
        const result = await codeOut.snapshotNativeCheckpoint(request);
        return { ...result, association: { spaceId: request.spaceId, source: request.source } };
      },
      bringCodeOut: async (input: Parameters<typeof codeOut.bringCodeOut>[0]): Promise<NativeTransferSummary> => {
        const binding = await associated(input);
        if (binding && input.spacePath !== spaceProjectPath(input.spaceId, binding.metadata.repository)) throw bundleFailure('agent_source_mismatch');
        const result = await codeOut.bringCodeOut(input);
        return binding ? { ...result, association: { spaceId: input.spaceId, source: binding.source } } : result;
      },
      describeApplyState: async (input: Parameters<typeof codeOut.describeApplyState>[0]) => {
        await associated(input);
        return codeOut.describeApplyState(input);
      },
      applyAsBranch: async (input: Parameters<typeof codeOut.applyAsBranch>[0]) => {
        await associated(input);
        return codeOut.applyAsBranch(input);
      },
      applyAsChanges: async (input: Parameters<typeof codeOut.applyAsChanges>[0]) => {
        await associated(input);
        return codeOut.applyAsChanges(input);
      },
    },
  };
}
