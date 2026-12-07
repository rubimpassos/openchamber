import type { PendingInboxMessage } from "@/lib/opencode/client"
import { isSpaceArchiveDirectory } from "@/lib/spaces/space-archives"
import type { SessionMessagePageSource, SessionMessageTarget } from "./session-message-loader"

export const readPendingInbox = async (
  sdk: SessionMessagePageSource,
  target: SessionMessageTarget,
): Promise<readonly PendingInboxMessage[] | null> => {
  if (!sdk.getSessionInbox || isSpaceArchiveDirectory(target.directory)) return null
  try {
    return await sdk.getSessionInbox(target.sessionID, target.directory)
  } catch {
    return null
  }
}
