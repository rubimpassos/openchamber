import { describe, expect, test } from "bun:test"
import { OpenCode } from "@opencode/client"
import { projectSession, withSessionMetadata } from "./projection"
import type { Metadata, Session } from "./model"
import type { SyncEvent } from "./events"
import { classifyStreamPayload, createEventPipeline } from "@/sync/event-pipeline"
import { applyDirectoryEvent } from "@/sync/event-reducer"
import { applySessionEventsToGlobalSessions } from "@/sync/session-event-router"
import { INITIAL_STATE, type State } from "@/sync/types"
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { getSessionGoal } from "@/lib/sessionGoalMetadata"
import { areSessionListsEquivalent } from "@/sync/live-aggregate"

const directory = "/spaces/abcdef123456/work"
const hostGoal = { id: "host", objective: "Host objective", status: "paused" }
const childGoal = { id: "child", objective: "Unchecked objective", status: "active" }
const metadata = (goal: Metadata | null): Metadata => ({ other: "new", openchamber: { goal, work: { state: "open" } } })
const info = {
  id: "ses_goal", projectID: "project", location: { directory }, title: "Current", cost: 5,
  tokens: { input: 1, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 1 }, metadata: metadata(hostGoal), openchamberGoalProjection: "projected" as const,
}

const native = (goal: Metadata | null, marker?: Session["openchamberGoalProjection"]) => ({
  id: "evt_goal", type: "session.metadata.updated", created: 1, location: { directory },
  durable: { aggregateID: info.id, seq: 1, version: 1 },
  data: { sessionID: info.id, metadata: metadata(goal), ...(marker ? { openchamberGoalProjection: marker } : {}) },
})
const custom = (goal: Metadata | null, marker?: Session["openchamberGoalProjection"]) => ({
  type: "openchamber:session-metadata",
  properties: { sessionID: info.id, metadata: metadata(goal), ...(marker ? { openchamberGoalProjection: marker } : {}) },
})

function setup() {
  const prior = projectSession(info)
  const neighbor = projectSession({ ...info, id: "ses_neighbor" })
  const state: State = { ...INITIAL_STATE, session: [prior, neighbor], sessionTotal: 2,
    sessionEventRevision: {}, sessionDeletedRevision: {} }
  useGlobalSessionsStore.getState().applySnapshot([prior, neighbor], [])
  const apply = (events: readonly SyncEvent[]) => {
    applySessionEventsToGlobalSessions(events)
    for (const event of events) applyDirectoryEvent(state, event)
  }
  const receive = (payload: unknown) => {
    const classified = classifyStreamPayload(payload, directory)
    if (classified.kind !== "events") throw new Error("Expected session events")
    apply(classified.events.map((entry) => entry.event))
  }
  const records = () => [state.session[0], useGlobalSessionsStore.getState().entityById.get(info.id)]
  return { state, prior, neighbor, apply, receive, records }
}

describe("accepted goal metadata events", () => {
  for (const source of [native, custom]) {
    test(`${source.name} retains only the proven host goal while unavailable`, () => {
      const f = setup()

      f.receive(source(childGoal, "unavailable"))

      for (const session of f.records()) {
        expect(getSessionGoal(session)?.id).toBe("host")
        expect(session?.openchamberGoalProjection).toBe("unavailable")
        expect(session?.metadata).toEqual(metadata(hostGoal))
      }
      expect(f.state.session[1]).toBe(f.neighbor)
    })

    test(`${source.name} cannot resurrect a revoked goal with unmarked metadata`, () => {
      const f = setup()
      f.receive(source(childGoal, "revoked"))

      f.receive(source(childGoal))

      for (const session of f.records()) {
        expect(getSessionGoal(session)).toBeNull()
        expect(session?.openchamberGoalProjection).toBe("revoked")
        expect(session?.metadata?.openchamber).not.toHaveProperty("goal")
      }
    })

    test(`${source.name} projected null clears the goal and unmarked data cannot refill it`, () => {
      const f = setup()
      f.receive(source(null, "projected"))
      for (const session of f.records()) expect(session?.metadata?.openchamber).toMatchObject({ goal: null })

      f.receive(source(childGoal))

      for (const session of f.records()) expect(getSessionGoal(session)).toBeNull()
    })
  }

  test("a repeated projected create replaces goal authority without rolling back later directory row fields", () => {
    const f = setup()
    f.receive(custom(childGoal, "revoked"))

    f.receive({
      id: "evt_create", type: "session.created", created: 1, location: { directory },
      data: { sessionID: info.id, projectID: info.projectID, location: { directory }, slug: "goal", version: "2.3.2",
        title: "Initial", metadata: metadata(hostGoal), openchamberGoalProjection: "projected" },
    })

    expect(f.state.session[0]?.title).toBe("Current")
    expect(f.state.session[0]?.cost).toBe(5)
    for (const session of f.records()) expect(getSessionGoal(session)?.id).toBe("host")
  })

  test("an unmarked metadata result cannot inherit a previous projected marker", () => {
    const prior = projectSession(info)

    const result = withSessionMetadata(prior, metadata(childGoal))

    expect(getSessionGoal(result)?.id).toBe("host")
    expect(result.openchamberGoalProjection).toBe("unavailable")
  })

  test("fresh proof replaces a cached record with identical JSON in both live comparisons and reducers", () => {
    const projected = projectSession(info)
    // Rebuild only the persisted fields, without carrying the in-memory symbol.
    const { id, projectID, directory: ownedDirectory, title, cost, tokens, time, metadata: fields, openchamberGoalProjection } = projected
    const seed: Session = { id, projectID, directory: ownedDirectory, title, cost, tokens, time, metadata: fields, openchamberGoalProjection }
    const f = setup()
    f.state.session[0] = seed
    useGlobalSessionsStore.getState().applySnapshot([seed], [])

    f.receive(native(hostGoal, "projected"))

    for (const session of f.records()) expect(getSessionGoal(session)?.id).toBe("host")
    expect(areSessionListsEquivalent([seed], [projected])).toBe(false)
  })

  test("the actual SDK stream preserves provenance and metadata transitions remain ordered through batching", async () => {
    const f = setup()
    const payloads = [
      native(hostGoal, "projected"), native(childGoal), native(childGoal, "revoked"), native(childGoal),
      { id: "evt_idle", type: "session.idle", created: 2, location: { directory }, data: { sessionID: info.id } },
    ]
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode(payloads.map((payload) => `data: ${JSON.stringify(payload)}\n\n`).join(""))) },
    })
    const sdk = OpenCode.make({
      baseUrl: "http://goal-stream.invalid",
      fetch: async () => new Response(body, { headers: { "content-type": "text/event-stream" } }),
    })
    let cleanup: (() => void) | undefined
    const observedGoals: Array<string | null> = []
    const delivered = new Promise<void>((resolve) => {
      const pipeline = createEventPipeline({
        sdk, transport: "sse",
        onEvents: (_directory, batch) => {
          for (const event of batch) {
            f.apply([event])
            if (event.type === "session.patched") observedGoals.push(getSessionGoal(f.state.session[0])?.id ?? null)
          }
          if (batch.some((event) => event.type === "session.idle")) resolve()
        },
      })
      cleanup = pipeline.cleanup
    })
    try {
      await delivered

      expect(observedGoals).toEqual(["host", "host", null, null])
      for (const session of f.records()) {
        expect(getSessionGoal(session)).toBeNull()
        expect(session?.openchamberGoalProjection).toBe("revoked")
      }
    } finally { cleanup?.() }
  })
})
