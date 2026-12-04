import { OpenChamberControlError } from '../openchamber-control/error.js';
import { createOpenCodeClient } from '../openchamber-sessions/opencode-client.js';
import type { OpenCodeClientOptions } from '../openchamber-sessions/opencode-client.js';
import type { DispatchSessionBackend } from '../dispatch-results/runtime.js';
import type { BotWorkSessionBinding } from './work-sessions.js';

type Binding = BotWorkSessionBinding;
export function createBotWorkSessionBackends(owners: {
  readonly read: (sessionId: string) => Promise<Binding | null>;
  readonly spaceClientOptions: (binding: Binding & { readonly space: NonNullable<Binding['space']> },
    resultOnly: boolean) => Promise<OpenCodeClientOptions>;
}) {
  const backendFor = async (sessionId: string, resultOnly: boolean): Promise<DispatchSessionBackend | undefined> => {
    const binding = await owners.read(sessionId);
    if (binding?.agent) throw new OpenChamberControlError('Agent work has no admitted result source reader.', 501,
      { code: 'BOT_WORK_SOURCE_UNAVAILABLE' });
    if (!binding?.space) return undefined;
    const client = createOpenCodeClient(await owners.spaceClientOptions({ ...binding, space: binding.space }, resultOnly));
    return {
      id: binding.space.spaceId,
      fetchActiveSessionStatuses: () => client.session.active(),
      readSession: (id) => client.session.get({ sessionID: id }),
      readMessages: (id, query) => client.message.list({ sessionID: id, ...query }),
      isSessionArchived: async (id) => Boolean((await client.session.get({ sessionID: id })).time.archived),
      sendSynthetic: (id, message) => client.session.synthetic({ sessionID: id, ...message }),
    };
  };
  return {
    dispatchBackend: (sessionId: string) => backendFor(sessionId, false),
    dispatchResultBackend: (sessionId: string) => backendFor(sessionId, true),
  };
}
