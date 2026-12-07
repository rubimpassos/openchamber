import { assertSplitNativeCheckout } from './split-work-create.js';
import type { BotWorkSessionBinding, createBotWorkSessions } from './work-sessions.js';

type Owners = {
  readonly options: Parameters<typeof createBotWorkSessions>[0];
  readonly read: (sessionId: string) => Promise<BotWorkSessionBinding | null>;
  readonly isCreating: (sessionId: string) => boolean;
};

/** Admission for tool visibility. The checkpoint request still re-enters its ledger's authorization. */
export function createBotWorkCheckpointAdmission({ options, read, isCreating }: Owners) {
  return async (binding: BotWorkSessionBinding): Promise<boolean> => {
    if (!options.separated || !options.checkpoint || !options.checkpointAvailable?.()
      || !options.spacePlacement || binding.agent || binding.role !== 'work' || !binding.space
      || binding.space.rootSessionId !== binding.sessionId || binding.parentSessionId !== binding.mainSessionId) return false;
    const bot = await options.readBot(binding.botId);
    const access = bot.projects[binding.projectId];
    if (!bot.isolated || access !== 'pr' && access !== 'merge') return false;
    const placement = await options.spacePlacement.reuse({
      ...binding.space, botId: binding.botId, projectId: binding.projectId,
    });
    if (placement.state !== 'ready' || placement.binding.source.kind !== 'native-bot-checkout'
      || !placement.binding.main || placement.binding.capture.spaceId !== binding.space.spaceId
      || placement.binding.capture.directory !== binding.directory) return false;
    await assertSplitNativeCheckout({ options, read, isCreating: () => isCreating(binding.sessionId) }, {
      project: { id: binding.projectId, path: binding.space.hostDirectory },
      owner: { kind: 'native-session', botId: binding.botId, sessionId: binding.sessionId },
    }, placement.binding.main);
    return Boolean(options.checkpointAvailable?.());
  };
}
