import { describe, expect, test } from "bun:test"
import type { Session } from "@/lib/opencode/model"
import { isGlobalSessionDeferrableUpdate, useGlobalSessionsStore } from "./useGlobalSessionsStore"

const session: Session = {
  id: "ses_goal_projection", projectID: "project", directory: "/spaces/abcdef123456/work",
  title: "Goal", cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 2 },
  metadata: { openchamber: { work: { state: "open" } } },
}

describe("global list goal projection authority", () => {
  test("publishes marker-only transitions and keeps revocation against an unmarked row", () => {
    const store = useGlobalSessionsStore.getState()
    store.applySnapshot([session], [])

    for (const [marker, expected] of [
      ["unavailable", "unavailable"], ["revoked", "revoked"], [undefined, "revoked"],
    ] as const) {
      const incoming = { ...session, openchamberGoalProjection: marker }
      store.upsertSession(incoming)

      expect(useGlobalSessionsStore.getState().entityById.get(session.id)?.openchamberGoalProjection).toBe(expected)
    }
  })

  test("does not defer an authority change along with streamed usage", () => {
    const incoming: Session = {
      ...session, openchamberGoalProjection: "unavailable", time: { ...session.time, updated: 3 },
    }

    expect(isGlobalSessionDeferrableUpdate(session, incoming)).toBe(false)
  })
})
