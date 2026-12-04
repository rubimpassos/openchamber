import { registeredTransferProject } from '../agent-server/registered-transfer-project.js';
import type { ReadTransferProjectSettings } from '../agent-server/registered-transfer-project.js';
import { nativeBotCheckoutSourceSchema } from '../spaces/transfer-bundle.js';
import type { NativeBotCheckoutSource } from '../spaces/transfer-bundle.js';
import { fail } from './production-worktree-contracts.js';
import { createNativeCheckoutOwner } from './production-worktree-owner.js';

export function createNativeBotTransferSourceResolver(options: {
  readonly dataDir: string;
  readonly readSettings: ReadTransferProjectSettings;
}) {
  const checkouts = createNativeCheckoutOwner(options.dataDir);
  return async (input: NativeBotCheckoutSource): Promise<string> => {
    const source = nativeBotCheckoutSourceSchema.parse(input);
    const project = await registeredTransferProject(source.projectDirectory, options.readSettings);
    if (project.id !== source.projectId) fail('BOT_WORKTREE_OWNERSHIP');
    const checkout = await checkouts.resolve({
      project: { id: source.projectId, path: project.directory },
      owner: { kind: 'native-session', botId: source.botId, sessionId: source.sessionId },
    });
    if (!checkout) fail('BOT_WORKTREE_OWNERSHIP');
    return checkout.directory;
  };
}
