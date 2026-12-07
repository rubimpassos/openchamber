# Private split Bot lifecycle

## Ownership

`createSplitBotOwner({ dataDir, upstream, readBot, listProjects, select, now?,
work, results })` composes the current-main mapping, main-create consumer,
native creation callback and main result receiver. Construction performs
no execution, subscribes to nothing and mounts no routes.

`work` is the existing work owner's `prepareSplitMainCreation`, `read` and
`assertSplitNativeCheckout`
capability. `results` is an existing dispatch-results instance's `register`
capability. The lifecycle creates neither a work owner nor a result collector.
The parent can bind the work owner's deferred `mainFor` dependency to this
composition's `mainFor(sessionId)`.

This is a private module and lifecycle contract. The existing mapping, work,
placement and receipt owners retain their formats, IDs, locking and atomic
writes. No migration or public export is added. The constructed chat host binds
its existing authenticated public main routes to this owner after readiness.
Web, Electron, hosted mobile and Capacitor share that server behavior. VS Code
has no Bot backend. Private `pr` and `merge` Space creation uses the authenticated
agent checkout port. Private non-Space initial creation uses the existing agent
native-work port; the bounded native composer admission is documented in
[host-composition.md](host-composition.md).
The required `isSpaceSession(sessionId)` callback comes from authoritative owner
placement, including sessions outside this Bot's records.

## Invariants

- `ensure(botId)` uses the existing allocation owner and queues inbox recovery
  after a successful ensure. `read(botId)` reads that owner's durable mapping.
  `mainFor(sessionId)` returns only its current ready Bot and directory.
  An interrupted allocation is resumed by `ensure` with the same saved capture.
- `recover()` schedules every current ready main at startup or reconnect.
  `wake(sessionId)` resolves the candidate through the private mapping and
  schedules only a current ready main. It cannot allocate or adopt a mapping.
  Neither call waits for inbox completion; `drain()` is the completion barrier.
- Each main has one runner and a coalesced pending hint. Consuming a hint happens
  before awaiting a page, so a wake during that pull remains pending. Recovery
  enumeration never clears pending hints, including those admitted during it.
- The existing consumer bounds each pull to 16 pages. A full pull schedules
  another pass through an event-loop turn without requiring another wake.
  Mains run independently, so a blocked or failed main leaves others running.
- A failed pull remains observable through `drain()` until a later successful
  pull for that Bot. A wake or reconnect schedules another attempt. Failure
  alone starts no retry loop or polling timer. Successful mains keep their
  bounded continuations even when another main fails.
- The consumer retains settlement loss under its original call ID and result.
  Reconnect and reconstruction replay that receipt even if the remote page is
  empty. An interrupted native creation stays uncertain and never creates again.
- Non-Space creation retains the real work allocation before calling the agent
  under the existing main-create receipt and main lock. Acknowledgement saves the
  canonical agent directory separately from the registered project path.
  Revoked access, changed placement and a known Space address or ID refuse.
  Missing result-source reads return `not-scheduled`, without a collector entry.
  The agent's existing read-only permission profile is unchanged.
- `receiverFor(sessionId)` requires a current private main and returns only
  `BotMainResultReceiver`. It pins the capture and reuses the existing receiver's
  repeated current-map, grant, archive and stable-message-ID checks.
  Source association requires a privately recorded placed work root with the
  exact session, Bot, main and parent IDs, a current own project grant and the unchanged
  registered source path. Display metadata supplies no association authority.
- `admitMainSession(sessionId)` returns null only for an unknown current mapping.
  A known main is held through the existing capture lock while authenticated
  `main-read` verifies its native root, saved ID/lead time/directory and archive
  state. Current Bot/project admission is checked again after the probe.
  Before inference, existing `main-sync` refreshes the current name and mission at the exact
  acknowledged address, followed by another address and grant check. This uses
  the existing execution adapter inside the held lock and never reacquires it
  through `ensure`. A resuming result receiver also refreshes through `main-sync`
  after source association and before delivery; archived results remain non-resuming.
  Its optional `{ refreshPurpose: false }` retains the same current owner,
  grant, native receipt and archive checks while allowing controls such as Stop
  to work during an instruction-store outage. The HTTP owner selects refresh
  only for prompt, command and synthetic submissions.
  Failure refuses without creation, replacement or local execution. The host's
  HTTP guard consumes this address before forwarding allowed native actions
  with their original unread body.
- `renameMainSession(sessionId, { directory, title })` returns null for an unknown
  current mapping. It holds the same capture lock through fresh admission with
  purpose refresh disabled and the exact native title write. The supplied
  directory must match the captured verified address. The authenticated Agent
  bridge receives only `{ title }`, with the captured native ID and directory.
  No permission, metadata, archive, transcript or allocation write is admitted.
- `archiveMainSession(sessionId, { archivedAt, directories })` returns null only
  for an unknown current mapping. A timestamp archives; null restores.
  It holds the canonical capture lock through a fresh exact native/root/address
  probe, enabled Bot and registered-project grant recheck, and the authenticated
  Agent archive leaf's response. Every supplied directory must match.
  The archive operation alone allows a verified archived main; it never invokes
  inference admission, purpose sync, ensure, replacement or a retained callback.
  Failure preserves the mapping and returns no successful mutation receipt.
  A lost response can leave the native archive state changed. Retrying the same
  explicit action is safe and never creates or reconstructs a transcript.
  `split-main-admission.ts` owns the common verifier used by existing admission
  and this scoped operation; callers still own the canonical lock.
- `withMainAdmission(sessionId, operation)` is the unmounted private queue/goal
  facade implementing `SplitWorkQueueMainAdmission`. It takes the same acknowledged
  main owner once, performs the same current native admission with purpose refresh
  disabled, and awaits `operation(recheck)`. The bound `recheck(requestedId)`
  repeats that admission without taking the owner lock again. It rejects another
  requested ID and a scope whose callback has returned or thrown, including a
  scope released during an in-flight native read. Unknown mains refuse before
  invoking the callback; a callback may itself return null.
  Both the callback and each recheck remain tracked by `admit`, so shutdown aborts
  their native requests and drains their work. Queue inspection writes no purpose
  knowledge and remains available during a knowledge-store failure.
- `nativeCheckouts.create/resolve` wraps the existing authenticated ID-only agent
  port in the same lifetime admission as other private operations. Its mandatory
  callback reads the existing placement/work capture, compares the complete saved
  main against the current ready mapping, requires an enabled isolated Bot, unique
  canonical registrations and current `pr` or `merge` access, and checks an
  established native root in its captured Space. Read-only work has no checkout
  authority. The private composition injects this port into placement through a
  deferred dependency; construction allocates nothing.
- `stop()` synchronously rejects new admission and aborts one stable lifetime
  signal. All private agent calls, including mapping and receiver reads that
  have no per-call signal argument, use that signal. Native creation receives it
  through the existing callback. Repeated stops share one promise.
- Stop joins admitted lookups, mapping operations, pulls and receiver operations,
  including their durable receipt writes and scheduled bounded continuation.
  A cooperative cancellation can leave remote settlement for recovery; its
  local receipt is durable before stop resolves. The parent awaits stop before
  closing agent or Space transports and also drains its existing collector.

## Decisions

### Why rename has an exact operation

The existing UI title update shares native PATCH with permission, metadata and
archive changes. Parsing a known main's title-only body and retaining its owner
lock through the authenticated write preserves rename without allowing those
other fields or forwarding a consumed request body through the generic proxy.

### Why recovery schedules individual pulls

The consumer's aggregate recovery reports one reschedule boolean or a failure.
Scheduling its existing per-main pull preserves each successful main's continuation
when another fails and prevents a held main from serializing unrelated work.

### Why the receiver stays narrow

Result delivery does not authorize reading a main's messages or active status,
or establish event provenance. The collector's optional `resolveResultReceiver`
accepts this port directly. Source reads and event provenance keep their
independently admitted backend resolver. This lifecycle cannot supply a local
host fallback.

### Why the queue gets a bound main recheck

Split creation already takes main then work ownership. Calling the public
locking main admission while holding work ownership can invert that order or
reacquire the held main lock. The private facade shares the existing native
admission body, keeps main ownership around its awaited callback, and supplies
a recheck valid only for that callback's captured main. Purpose refresh remains
with prompt/result wake admission; queue inspection opts out.

### Why checkout admission does not retain a creation closure

An earlier work root must resolve while another creation is in flight and after
owner reconstruction. The placement record supplies its captured main and
project; the work record supplies its exact root association. Only the currently
executing creation call can precede its native session, and that temporary
exception is released on exit. These owners already persist those identities and retain the same
file-lock ordering, so no separate allocation registry is needed.

## Runtime ports still owned by the parent

The subscription owner calls these concrete ports:

```ts
type RuntimePorts = {
  recover(): Promise<void>;
  wake(sessionId: string): Promise<void>;
  ensure(botId: string): Promise<BotMainSession>;
  mainFor(sessionId: string): Promise<{ botId: string; directory: string } | null>;
  receiverFor(sessionId: string): Promise<BotMainResultReceiver>;
  admitMainSession(sessionId: string, options?: { refreshPurpose?: boolean }): Promise<BotMainSession | null>;
  renameMainSession(sessionId: string, input: { directory: string; title: string }): Promise<Response | null>;
  withMainAdmission: SplitWorkQueueMainAdmission;
  admitAgentWorkSession(input: { sessionId: string; directory: string }): Promise<{
    sessionId: string; projectId: string; directory: string;
  }>;
  drain(): Promise<void>;
  stop(): Promise<void>;
};
```

Startup calls `recover`; an agent reconnect calls it again. If the runtime also
needs to resume allocating mains before anyone opens them, it must supply the
known Bot IDs to `ensure`. The mapping's existing enumeration exposes ready
captures only; an event or execution snapshot cannot supply missing owner IDs.

Wake integration must extract the candidate session ID from the existing
authenticated agent stream's main-create metadata hint. The parent supplies
provenance as subscription context, never from a payload. No event shape or new
listener is invented here.

The host binds existing-main admission to its authenticated conversation guard.
It covers native per-session composer/control routes only. Allowed actions and
the missing parsed batch-update admission port are listed in
[host-composition.md](host-composition.md). Public main discovery and ensure
delegate to this same owner through chat composition.

The parent binds the existing collector's
`resolveResultReceiver(sessionId)` through the exact `mainFor(sessionId)` lookup,
then `receiverFor(sessionId)` for that current main. An unknown receiver returns
`undefined` to keep the collector's existing backend/local decision; a known
unavailable main must throw. The separate `resolveSessionBackend(sessionId)`
resolves Space reads and event authority through `work.dispatchBackend`, and
acknowledged agent reads through the owner's separate `agentResultSource`;
a known missing placement must throw. Where required, the parent also supplies
`beforeWake(sessionId)`. The receiver supplies no `id`, `fetchActiveSessionStatuses`,
`readSession` or `readMessages`, and cannot authorize main-source events.
The subscription owner forwards placed events with
`results.processPayload(payload, backendId)` and calls `results.reconcile()` on
a placed stream reconnect. The parent closes subscriptions, awaits
`owner.stop()` and `results.stop()`, then closes transports.

The front-door runtime now supplies the private host composition's dedicated
[`split-results.ts`](host-composition.md) factory. It wraps the existing captured
Space backend with fresh work/project/current-main admission, resolves the agent
main only as a receiver and repeats its permission admission before a resuming
delivery. Ordinary collectors and historical entries are not part of that
instance. Acknowledged non-Space work uses the authenticated
[agent result reader](split-agent-result-source.md). Its callback holds
`mains.withCurrent` only during collection; creation registration never reacquires
the main lock it already holds. Both work placements use the independent main
receiver and the same existing result serializer.

`withAgentWorkCurrent` supplies read-only current owner records for both the
agent result reader and native follow-up adapter. It adds no sending policy to
result reads. The separate `admitAgentWorkSession` adapter checks its own
effect policy, invokes receipt-backed agent admission under the current-main
lock, then rechecks owner scope and grants after the RPC. The authenticated
host composer guard uses that port for acknowledged non-Space roots and leaves
native body parsing and forwarding with the existing route.

## Validation

`split-owner.test.js` drives real durable mappings, inboxes, creation, placement
and result registration against the existing controlled peers. Promise barriers
hold exact page snapshots and native operations. It covers wakes during recovery,
independent mains, retained failure, lost settlement, bounded rescheduling,
cancellation and draining before reconstruction.

`split-owner-results.test.js` drives real placed creation and the real collector
through the receiver-only resolver and authenticated agent service. It covers
archived non-resuming delivery, a retained durable collector entry after a lost
response and retry under its exact saved ID, current association changes and
stopping a held read. No main source-read adapter or host fallback is supplied.
These are deterministic local composition
checks. They establish no provider authentication, model turn, container isolation
or production mounting. The private production host seam and its lifecycle
checks are described in [host-composition.md](host-composition.md). The parent
owns remaining native event mounting, direct-dispatch admission, combined compilation and full
runtime parity proof, including the mission-purpose discriminator in host composition.

`split-owner-admission.test.js` proves repeated bound admission under the actual
main owner, wrong/unknown/archived/revoked identity refusal, purpose refresh
opt-out and preservation, callback lifetime, shutdown drain and direct composition
with the private captured work port. Its controlled peer uses the real authenticated
main execution service and performs no Git, external provider or container action.
`split-owner-admission.mutation.test.js` removes canonical main locking and the
bound identity/lifetime check in disposable copies. The corresponding controls
must fail on each copy before passing with the owner.

`split-owner-native.test.js` exercises this composition with real authenticated
agent checkout services and disposable Git repositories. It proves pending
capture before allocation, `pr`/`merge` creation, read exclusion, restart and
concurrent reuse, revocation during allocation, receipt replay, native root
admission and preservation of primary contents, index, HEAD and configuration.
The Space peer remains controlled; Docker and combined compilation belong to
the parent.
`split-owner-native-races.test.js` checks an uncertain native creation against
current archive/deletion state after reconstruction and resolves an earlier root
while another creation is held at selection.
`split-owner-native.mutation.test.js` separately removes the preallocation write,
mandatory work admission, final provisioning admission and creation-release check
in disposable module copies. The corresponding creation and refusal assertions
must fail on those copies.
The production sources remain intact.

`split-owner-agent.test.js` drives the same lifecycle and exact-call receipts
through the real authenticated native-work service against a controlled native
HTTP peer. It covers canonical registry aliases, durable ownership, scope
revocation, changed placement, interrupted calls and explicit source-read refusal.
These fixtures perform no Git, provider, account or container operation.

Run `GIT_MASTER=1 bun run --cwd packages/web test server/lib/bots/split-owner.test.js server/lib/bots/split-owner-results.test.js server/lib/bots/split-owner-native.test.js server/lib/bots/split-owner-native-races.test.js server/lib/bots/split-owner-native.mutation.test.js --maxWorkers 1`.
