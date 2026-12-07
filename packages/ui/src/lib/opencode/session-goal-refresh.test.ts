import { expect, spyOn, test } from "bun:test"
import { opencodeClient } from "./client"
import { projectSession } from "./projection"
import { classifyStreamPayload } from "@/sync/event-pipeline"
import { applyDirectoryEvent } from "@/sync/event-reducer"
import { applySessionEventsToGlobalSessions } from "@/sync/session-event-router"
import { ChildStoreManager } from "@/sync/child-store"
import { resyncDirectoryAfterReconnect } from "@/sync/session-reconnect-recovery"
import { createEventRoutingIndex } from "@/sync/event-routing-index"
import { addLinkedIssues, patchSessionMetadata, setActionRefs } from "@/sync/session-actions"
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { getSessionGoal } from "@/lib/sessionGoalMetadata"
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from "@/lib/runtime-switch"

const goal = { id: "host", objective: "Host goal", status: "paused" }
const nextGoal = { id: "next", objective: "Current host goal", status: "active" }
const wire = {
  id: "ses_refresh", projectID: "project", location: { directory: "/spaces/abcdef123456/work" },
  title: "Goal", cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 1 }, metadata: { openchamber: { goal } }, openchamberGoalProjection: "projected" as const,
}

function setup() {
  const previousRuntime = { apiBaseUrl: getRuntimeApiBaseUrl(), runtimeKey: getRuntimeKey() }
  switchRuntimeEndpoint({ apiBaseUrl: "http://goal-refresh.invalid", runtimeKey: "goal-refresh" })
  opencodeClient.reconnectToRuntimeBaseUrl()
  const manager = new ChildStoreManager()
  const store = manager.ensureChild(wire.location.directory, { bootstrap: false })
  const prior = projectSession(wire)
  store.setState({ session: [prior], session_status: { [wire.id]: { type: "busy" } } })
  useGlobalSessionsStore.getState().applySnapshot([prior], [])
  setActionRefs(manager, () => wire.location.directory)
  const revoke = () => {
    const classified = classifyStreamPayload({
      type: "openchamber:session-metadata",
      properties: { sessionID: wire.id, metadata: { openchamber: {} }, openchamberGoalProjection: "revoked" },
    }, wire.location.directory)
    if (classified.kind !== "events") throw new Error("Expected metadata event")
    for (const { event } of classified.events) {
      applySessionEventsToGlobalSessions([event])
      const state = store.getState()
      const draft = { ...state, session: [...state.session] }
      applyDirectoryEvent(draft, event)
      store.setState(draft)
    }
  }
  const cleanup = () => {
    manager.disposeAll()
    switchRuntimeEndpoint(previousRuntime)
    opencodeClient.reconnectToRuntimeBaseUrl()
  }
  return { store, revoke, cleanup }
}

for (const duringRead of ["unavailable", "revoked"] as const) {
  test(`reconnect ${duringRead} preserves only the current goal authority`, async () => {
    const f = setup()
    const network = spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname
      if (path === "/api/session/active") return Response.json({ data: { [wire.id]: { type: "running" } } })
      if (path === `/api/session/${wire.id}`) {
        if (duringRead === "revoked") f.revoke()
        return Response.json({ data: duringRead === "unavailable" ? { ...wire, openchamberGoalProjection: "unavailable" } : wire })
      }
      if (path === "/api/form" || path === "/api/permission/request") return Response.json({ data: [] })
      throw new Error(`Unexpected request ${path}`)
    })
    try {
      const succeeded = await resyncDirectoryAfterReconnect(wire.location.directory, f.store,
        createEventRoutingIndex(), "stream-reconnect", () => false)

      expect(succeeded).toBe(true)
      expect(getSessionGoal(f.store.getState().session[0])?.id ?? null).toBe(duringRead === "unavailable" ? "host" : null)
      expect(f.store.getState().session[0]?.openchamberGoalProjection).toBe(duringRead)
    } finally { network.mockRestore(); f.cleanup() }
  })
}

const actions = [
  { name: "metadata", run: () => patchSessionMetadata(wire.id, wire.location.directory, (metadata) => ({ ...metadata, note: "new" })) },
  { name: "links", run: () => addLinkedIssues(wire.id, wire.location.directory, []) },
]
for (const { name, run } of actions) {
  for (const revoked of [false, true]) {
    test(`${name} reply ${revoked ? "cannot undo a later revocation" : "carries its confirmed host projection"}`, async () => {
      const f = setup()
      const network = spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const path = new URL(input instanceof Request ? input.url : String(input)).pathname
        if (path === `/api/session/${wire.id}`) return Response.json({ data: wire })
        if (path === `/api/openchamber/sessions/${wire.id}/${name}`) {
          if (revoked) f.revoke()
          return Response.json({ metadata: { openchamber: { goal: nextGoal } }, openchamberGoalProjection: "projected" })
        }
        throw new Error(`Unexpected request ${path}`)
      })
      try {
        const result = await run()

        expect(getSessionGoal(result)?.id ?? null).toBe(revoked ? null : "next")
        expect(getSessionGoal(useGlobalSessionsStore.getState().entityById.get(wire.id))?.id ?? null).toBe(revoked ? null : "next")
        expect(getSessionGoal(f.store.getState().session[0])?.id ?? null).toBe(revoked ? null : "next")
      } finally { network.mockRestore(); f.cleanup() }
    })
  }
}
