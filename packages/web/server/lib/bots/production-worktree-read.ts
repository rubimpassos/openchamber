import { registeredTransferProject } from '../agent-server/registered-transfer-project.js';
import { fail, nativeCheckoutOwnerKeySchema } from './production-worktree-contracts.js';
import type { NativeCheckoutBinding, NativeCheckoutOwner, NativeCheckoutRecord, NativeCheckoutRequest } from './production-worktree-contracts.js';

type Owner = {
  readonly locked: <Result>(request: NativeCheckoutRequest, operation: () => Promise<Result>) => Promise<Result>;
  readonly read: (request: NativeCheckoutRequest) => Promise<NativeCheckoutRecord | null>;
  readonly verify: (request: NativeCheckoutRequest, record: NativeCheckoutRecord) => Promise<NativeCheckoutBinding>;
};

/** Host-only scope. Its callback must not re-enter this checkout's lock. */
export function createNativeCheckoutRead(owner: Owner): NativeCheckoutOwner['withRead'] {
  return (input, admission, operation) => {
    const request = Object.freeze({ project: Object.freeze({ ...input.project }),
      owner: Object.freeze(nativeCheckoutOwnerKeySchema.parse(input.owner)) });
    return owner.locked(request, async () => {
      const current = async () => {
        await admission.assertCurrent(request);
        const project = await registeredTransferProject(request.project.path, admission.readSettings);
        if (project.id !== request.project.id) fail('BOT_WORKTREE_OWNERSHIP');
        const record = await owner.read(request);
        if (!record) fail('BOT_WORKTREE_OWNERSHIP');
        return owner.verify(request, record);
      };
      const before = await current();
      const result = await operation(before);
      const after = await current();
      if (JSON.stringify(before) !== JSON.stringify(after)) fail('BOT_WORKTREE_OWNERSHIP');
      return result;
    });
  };
}
