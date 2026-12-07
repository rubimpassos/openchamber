import { describe, expect, test } from "bun:test"
import type { SessionInfo } from "@opencode/client"
import type { Session } from "./model"
import { projectSession } from "./projection"
import { mergeSessionDirectoryMetadata } from "@/stores/globalSessionStructure"
import { mergeBootstrapSessions } from "@/sync/reconnect-recovery"
import { upsertSessionRecord } from "@/sync/session-records"
import { switchRuntimeEndpoint } from "@/lib/runtime-switch"
import { getSessionGoal } from "@/lib/sessionGoalMetadata"

const hostGoal = { id: "host", objective: "Host objective", status: "paused", updatedAt: 17, extra: "retained" }
const childGoal = { id: "child", objective: "Unchecked child", status: "active" }
const wire: SessionInfo & { openchamberGoalProjection: "projected" } = {
  id: "ses_goal", projectID: "project", location: { directory: "/spaces/abcdef123456/work" },
  title: "Before", cost: 1,
  tokens: { input: 1, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 2 },
  metadata: { openchamber: { goal: hostGoal, oldField: true }, other: "old" },
  openchamberGoalProjection: "projected",
}
const { openchamberGoalProjection: _projection, ...ordinaryWire } = wire

const row = (marker: "unavailable" | "revoked"): Session => {
  const info = {
    ...wire, title: "After", cost: 4, openchamberGoalProjection: marker,
    metadata: { openchamber: { goal: childGoal, work: { state: "open" } }, other: "new" },
  }
  return projectSession(info)
}

describe("Space list goal authority", () => {
  for (const marker of ["unavailable", "revoked"] as const) {
    test(`projects ${marker} from the host row and removes unchecked child goals`, () => {
      const projected = row(marker)

      expect(projected).toMatchObject({
        openchamberGoalProjection: marker, title: "After", cost: 4,
        metadata: { openchamber: { work: { state: "open" } }, other: "new" },
      })
      expect(projected.metadata?.openchamber).not.toHaveProperty("goal")
    })
  }

  test("never infers host authority from a child metadata marker", () => {
    const metadata = { openchamberGoalProjection: "revoked", openchamber: { goal: childGoal } }

    const projected = projectSession({ ...ordinaryWire, metadata })

    expect(projected).not.toHaveProperty("openchamberGoalProjection")
    expect(projected.metadata).toBe(metadata)
  })

  test("a directory mutation newer than the list read keeps its goal authority", () => {
    const current = projectSession({ ...wire, metadata: { openchamber: { goal: null } } })
    const incoming = row("unavailable")

    const result = mergeBootstrapSessions([incoming], [incoming], [current], {
      baselineRevision: 1, eventRevision: { [wire.id]: 2 },
    })

    expect(result.sessions[0]).toBe(current)
    expect(result.rootCount).toBe(1)
  })

  test("mirroring proven retained state into an unproved live row keeps the host goal", () => {
    const retained = mergeSessionDirectoryMetadata(row("unavailable"), projectSession(wire))
    const live = projectSession({ ...ordinaryWire, metadata: { openchamber: { goal: childGoal } } })

    const mirrored = mergeSessionDirectoryMetadata(retained, live)

    expect(getSessionGoal(mirrored)?.id).toBe("host")
    expect(mirrored.openchamberGoalProjection).toBe("unavailable")
  })

  const owners = [
    { name: "global", merge: (incoming: Session, existing: Session[]) =>
      existing.map((session) => session.id === incoming.id ? mergeSessionDirectoryMetadata(incoming, session) : session) },
    { name: "directory bootstrap", merge: (incoming: Session, existing: Session[]) =>
      mergeBootstrapSessions([incoming, ...existing.filter((session) => session.id !== incoming.id)],
        [incoming, ...existing.filter((session) => session.id !== incoming.id)], existing).sessions },
    { name: "open session", merge: (incoming: Session, existing: Session[]) => upsertSessionRecord(existing, incoming) },
  ]

  for (const { name, merge } of owners) {
    describe(name, () => {
      test("keeps the exact previous goal during unavailability while accepting unrelated fields", () => {
        const previous = projectSession(wire)
        const neighbor = projectSession({ ...wire, id: "ses_neighbor" })

        const result = merge(row("unavailable"), [previous, neighbor])
        const target = result.find((session) => session.id === wire.id)

        expect(target).toMatchObject({
          openchamberGoalProjection: "unavailable", title: "After", cost: 4,
          metadata: { openchamber: { goal: hostGoal, work: { state: "open" } }, other: "new" },
        })
        expect(target?.metadata?.openchamber).not.toHaveProperty("oldField")
        expect(result.find((session) => session.id === neighbor.id)).toBe(neighbor)
        expect(previous.metadata).toBe(wire.metadata)
      })

      test("revocation clears a previous goal and subsequent unavailability cannot restore it", () => {
        const previous = projectSession(wire)

        const revoked = merge(row("revoked"), [previous])
        const unavailable = merge(row("unavailable"), revoked)

        expect(revoked[0]?.metadata?.openchamber).not.toHaveProperty("goal")
        expect(unavailable[0]?.metadata?.openchamber).not.toHaveProperty("goal")
      })

      for (const scope of [
        { projectID: "other-project" },
        { directory: "/spaces/abcdef123456/other" },
        { directory: "/spaces/123456abcdef/work" },
      ]) {
        test(`does not retain a goal from a different scope ${JSON.stringify(scope)}`, () => {
          const previous = { ...projectSession(wire), ...scope }

          const result = merge(row("unavailable"), [previous])

          expect(result[0]?.metadata?.openchamber).not.toHaveProperty("goal")
        })
      }

      test("unavailability with no previous goal stays absent", () => {
        const previous = projectSession({ ...wire, metadata: { openchamber: { work: { state: "open" } } } })

        const result = merge(row("unavailable"), [previous])

        expect(result[0]?.metadata?.openchamber).not.toHaveProperty("goal")
      })

      for (const goal of [null, hostGoal]) {
        test(`a successful projection replaces stale authority with ${goal ? "the current goal" : "authoritative empty"}`, () => {
          const stale = merge(row("unavailable"), [projectSession(wire)])
          const incoming = projectSession({ ...wire, metadata: { openchamber: { goal } } })

          const result = merge(incoming, stale)

          expect(result[0]?.metadata).toEqual(incoming.metadata)
          expect(result[0]?.openchamberGoalProjection).toBe("projected")
        })
      }

      test("an unmarked goal cannot seed retention", () => {
        const previous = projectSession(ordinaryWire)

        const result = merge(row("unavailable"), [previous])

        expect(result[0]?.metadata?.openchamber).not.toHaveProperty("goal")
      })

      test("an unavailable goal keeps its proof through repeated failures", () => {
        const previous = merge(row("unavailable"), [projectSession(wire)])

        const result = merge(row("unavailable"), previous)

        expect(result[0]?.metadata?.openchamber).toMatchObject({ goal: hostGoal })
        expect(result[0]?.openchamberGoalProjection).toBe("unavailable")
      })

      test("an unmarked refresh cannot replace a host goal or undo a revocation", () => {
        const raw = projectSession({ ...ordinaryWire, metadata: { openchamber: { goal: childGoal } } })
        const current = merge(row("unavailable"), [projectSession(wire)])
        const revoked = merge(row("revoked"), [projectSession(wire)])

        const retainedResult = merge(raw, current)
        const revokedResult = merge(raw, revoked)

        expect(retainedResult[0]?.metadata?.openchamber).toMatchObject({ goal: hostGoal })
        expect(retainedResult[0]?.openchamberGoalProjection).toBe("unavailable")
        expect(revokedResult[0]?.metadata?.openchamber).not.toHaveProperty("goal")
        expect(revokedResult[0]?.openchamberGoalProjection).toBe("revoked")
      })

      test("an unavailable row with an unchecked goal is not proof of prior projection", () => {
        const previous: Session = { ...projectSession(ordinaryWire), openchamberGoalProjection: "unavailable" }

        const result = merge(row("unavailable"), [previous])

        expect(result[0]?.metadata?.openchamber).not.toHaveProperty("goal")
      })
    })
  }

  test("a retained goal from a previous runtime visit cannot seed a new projection", () => {
    switchRuntimeEndpoint({ apiBaseUrl: "https://goal-a.invalid", runtimeKey: "goal-a" })
    const prior = projectSession(wire)
    switchRuntimeEndpoint({ apiBaseUrl: "https://goal-b.invalid", runtimeKey: "goal-b" })
    switchRuntimeEndpoint({ apiBaseUrl: "https://goal-a.invalid", runtimeKey: "goal-a" })

    const result = mergeSessionDirectoryMetadata(row("unavailable"), prior)

    expect(result.metadata?.openchamber).not.toHaveProperty("goal")
  })
})
