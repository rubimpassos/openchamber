import type { Session } from "@/lib/opencode/model"
import { sessionParentID, withSessionMetadata } from "@/lib/opencode/projection"

type Metadata = NonNullable<Session["metadata"]>

export function withPatchedSessionMetadata(session: Session, metadata: Metadata): Session {
  const next = withSessionMetadata(session, metadata)
  // oh-my-openagent may set `omoParentID` after the session exists; nest it
  // then, as `session.created` would have. A native parent always wins.
  if (!next.parentID) {
    const parentID = sessionParentID({ metadata })
    if (parentID) next.parentID = parentID
  }
  return next
}
