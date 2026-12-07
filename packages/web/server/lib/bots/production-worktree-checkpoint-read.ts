import { registeredTransferProject } from '../agent-server/registered-transfer-project.js';
import { sameTransferSource } from '../spaces/transfer-bundle.js';
import { fail, nativeAssociationSchema, nativeCheckoutOwnerKeySchema } from './production-worktree-contracts.js';
import type { NativeCheckoutOwner, NativeCheckoutRecord, NativeCheckoutRequest } from './production-worktree-contracts.js';
import { sha } from './services/contracts.js';

type Owner = {
  readonly locked: <Result>(request: NativeCheckoutRequest, operation: () => Promise<Result>) => Promise<Result>;
  readonly read: (request: NativeCheckoutRequest) => Promise<NativeCheckoutRecord | null>;
  readonly verifyCheckout: (request: NativeCheckoutRequest, record: NativeCheckoutRecord) => Promise<void>;
};

/** Immutable evidence only. Its callback must not re-enter the checkout lock. */
export function createNativeCheckpointEvidenceRead(owner: Owner): NativeCheckoutOwner['withCheckpointEvidence'] {
  return (input, admission, operation) => {
    const association = nativeAssociationSchema.parse(input.association);
    const request = Object.freeze({
      project: Object.freeze({ ...input.project }), owner: Object.freeze(nativeCheckoutOwnerKeySchema.parse(input.owner)),
      resultSha: sha.parse(input.resultSha),
      association: Object.freeze({ ...association, source: Object.freeze(association.source) }),
    });
    return owner.locked(request, async () => {
      const current = async () => {
        await admission.assertCurrent(request);
        const project = await registeredTransferProject(request.project.path, admission.readSettings);
        if (project.id !== request.project.id) fail('BOT_WORKTREE_OWNERSHIP');
        const record = await owner.read(request);
        if (!record) fail('BOT_WORKTREE_OWNERSHIP');
        await owner.verifyCheckout(request, record);
        if (!sameTransferSource(request.association.source, { kind: 'native-bot-checkout', projectDirectory: record.projectPath,
          projectId: record.projectId, botId: record.owner.botId, sessionId: record.owner.sessionId })) fail('BOT_ISOLATED_SOURCE_MISMATCH');
        switch (record.state) {
          case 'preparing': return fail('BOT_WORKTREE_CREATE_UNSETTLED');
          case 'ready': return record;
          case 'adopting':
            if (record.adoption.resultSha !== request.resultSha) fail('BOT_ISOLATED_ADOPTION_PENDING');
            if (record.adoption.association.spaceId !== request.association.spaceId
              || !sameTransferSource(record.adoption.association.source, request.association.source)) fail('BOT_ISOLATED_SOURCE_MISMATCH');
            return record;
          default:
            record satisfies never;
            return fail('BOT_WORKTREE_OWNERSHIP');
        }
      };
      const before = await current();
      const result = await operation(Object.freeze({
        directory: before.directory, projectPath: before.projectPath, projectId: before.projectId,
        owner: Object.freeze({ ...before.owner }),
      }));
      const after = await current();
      if (JSON.stringify(before) !== JSON.stringify(after)) fail('BOT_WORKTREE_OWNERSHIP');
      return result;
    });
  };
}
