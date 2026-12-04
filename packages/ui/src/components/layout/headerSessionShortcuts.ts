import { isBotWorkerSession } from '@/lib/bots/sessionMetadata';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';

const listedSession = (sessionId: string) => useGlobalSessionsStore.getState().entityById.get(sessionId);

export const acceptsRenameShortcut = (sessionId: string): boolean => !isBotWorkerSession(listedSession(sessionId));

export const acceptsArchiveShortcut = (sessionId: string): boolean => {
  const session = listedSession(sessionId);
  return !session?.time.archived && !isBotWorkerSession(session);
};
