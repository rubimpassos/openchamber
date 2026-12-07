# Placed native Bot composer queue

## Ownership

`work-queue.ts` constructs one private server queue per captured Space through
`createMessageQueueRuntime`. The parent keeps one instance for that Space and
supplies the immutable Space, root, Bot, project, registered host directory,
execution directory and provider capture. Roots and their auxiliaries share the
instance; each native session retains its own ordered queue.

`createBotWorkQueues` retains these instances and reconstructs every persisted
capture before starting delivery. `work-sessions.ts` supplies native authority
and captured placement; `conversation-http.ts` supplies the normal Space-addressed
composer routes and complete dual-owner reads. `host.ts` composes these ports only
when trusted composition supplies `workQueueHub`. `server/runtime.ts` deliberately
does not supply it yet. Production routes remain unmounted until the private
goal composition below has passed the parent's runtime proof.

`work-queue-contract.ts` owns the captured placement schema and queue ports.
`createBotWorkGoalQueues` in `work-queue-goals.ts` is an explicit private
composition of those retained queues, the actual host goal lifecycle and the
existing generation-bound audit host. The `createBotsHost` opt-in constructs
it when supplied its existing trusted `workQueueHub`; the conversation HTTP guard
uses that owner's retained queues and unchanged Space event projection.

The host lifecycle starts this same owner, then recovers only its recorded
Space roots and auxiliaries. Space reconnect filters those bindings by Space ID;
a host reconnect checks the same bounded recorded set. Every recovery rechecks
current work admission and requires the originating delivery receipt. A merely
prepared goal is never activated by recovery. A refused session is reported with
its session, project and Space IDs through the existing host logger, while other
eligible sessions and legacy startup continue. No global session enumeration or
child goal namespace supplies authority.

Split Space work uses the same owner only when both `workQueueHub` and the trusted
split owner are supplied. Host composition supplies its private admission port:

```ts
const admittedWork = {
  ...work,
  ...work.splitQueueAdmission(splitOwner.withMainAdmission),
};
const queuedGoals = createBotWorkGoalQueues({
  dataDir, work: admittedWork, globalEventHub, publishCapturedQueueUpdate,
});
```

`withMainAdmission` implements `SplitWorkQueueMainAdmission` from
`split-work-dispatch.ts`. It takes the captured main session ID, holds that
main's existing canonical owner lock, verifies its acknowledged current capture,
and awaits the supplied operation. The operation receives the existing
`admitMainSession` admission body without reacquiring the main owner lock.
Each invocation verifies the requested ID, native main identity, archive state,
current Bot and project registration/grant just as ordinary split main admission
does. The callback cannot be the locking public `splitOwner.admitMainSession`.

The private split owner exposes `withMainAdmission` with that contract. It shares
the existing public admission body, disables purpose refresh for queue access,
and closes its bound recheck when the callback ends. Its callback and rechecks
use the existing shutdown admission tracking. Host composition passes
`splitOwner.withMainAdmission` directly as shown above. Agent reconnect first
recovers the main owner, then recovers goals for recorded Space roots and
auxiliaries. Startup and Space reconnect use the same bounded recovery path,
excluding non-Space agent work. The default work owner still refuses split goal admission.
Split mains, non-Space work, ordinary Spaces and unplaced queues retain their
existing routing.

Web and Electron will use this server owner. Hosted mobile and Capacitor will
use its authenticated routes and shared events. VS Code has no Bot backend and
remains unsupported. No UI files change in this integration.

## Invariants

- The existing locked adapter store saves a version 1 capture under
  `<dataDir>/bots/work-queue-captures/`. Reconstructing a queue with a different
  capture for the same Space fails before loading or dispatching it.
- Queue contents use the existing version 1 format at
  `<dataDir>/bots/work-queues/<spaceId>/message-queue.json`. Both files are mode
  0600. Existing ordinary Space and legacy conversation files are untouched;
  no stored format needs conversion.
- `readWorkSession` supplies the private session binding. Enqueue, management,
  reads and dispatch must match its exact captured Space, root, Bot, project and
  directories. Display metadata grants no queue authority.
- `assertCurrentWorkDispatch` receives the captured target immediately before
  dispatch. Split scope entry rechecks current main/project admission and the
  exact work and Space capture. Immediately before each captured fetch/effect,
  the split transport also rechecks native session identity, archive state and
  permissions. Ordinary work retains its existing native permission refresh at
  dispatch. The existing queue admission hook additionally requires the captured
  specific provider/model selection.
  Later UI selection and current Bot defaults cannot replace an item's selection.
- `readReadyCapturedSpace` must check the captured placement's current readiness
  on every call and return only its scoped transport and preparation operations.
  It has no host transport or inference fallback. Directory-scoped OpenCode reads
  use `location[directory]` and the encoded directory header.
- Its `dispatchAdmission` identifies which owner guards captured effects:
  `queue` means the queue applies current dispatch admission before writes;
  `captured` means the split transport rechecks current access and native
  permissions itself before every fetch/effect. The queue skips its duplicate
  check only for the latter.
- Knowledge synchronization and complete goal preparation are required captured
  operations. The private composition fits and stores the objective through the
  captured Space, then commits authoritative metadata through the actual host
  goal lifecycle. It never activates the child's independent goal loop.
- Only captured Space/session events reach the existing queue event reducer.
  A directoryless event normalized by the hub to `global` is accepted only for
  the exact captured Space; the queue's session snapshot still must match the
  immutable directory. Queue membership supplies their synchronous filter; an
  event establishes no binding. Dispatch still reads the private binding afresh.
  Global reconnects recheck this queue through its captured transport. A move
  event cannot redirect it outside its immutable directory.
- Start, idle checks, cancellation, reorder, take, retry, synthetic identities,
  file persistence and shutdown drain remain with the ordinary queue runtime.
  Composer entries keep attachment originals, context, commands, mentions and
  queued goals. They do not become legacy Bot notices or items.
- Remove, Clear, reorder and take need the private binding, but do not require
  current inference permission or a running Space. Failed admission/readiness
  retains the item under the ordinary retry policy. An earlier model write may
  remain valid when a later admission is refused; remaining content stays queued.
  Stop ends subscriptions and awaits pending management, active dispatches and their queue writes
  before the parent closes the transport.
- An offline Bot owner cannot dispatch. This queue survives its reconstruction;
  ordinary non-Bot Space queues retain their independent execution inside Spaces.
- The new native queue marker is `queueOwner: 'bot-work'`. Management replies and
  host events retain the Space ID; session rows retain their execution directory.
  A Space-addressed snapshot keeps the child's ordinary `{ revision, sessions }`
  and adds `work: { revision, sessions }`, whose revision belongs to that Space's
  retained host queue. There is no combined revision counter.
- A child snapshot failure, malformed payload, foreign directory or existing
  nonempty child queue for a privately bound native work session refuses the whole
  snapshot. It supplies no empty success that could clear previously displayed
  state and never hides or takes over old child items. Management of retained host
  items still works without a running Space or current inference permission.
- Child reads use the existing captured `botSpaceFetch` transport, its 8 MiB
  response bound and 30-second deadline. Composer parsing keeps the existing
  40 MiB route limit and queue capacity. Child knowledge uses the existing
  `/api/session-knowledge/sync` with captured directory and a required
  `{ synced: true }` response; a false or malformed acknowledgement retains work.

## Decisions

### Why the owner retains the queue on the host

The current Bot definition and private work binding live on the host. Keeping
their dispatch admission beside the existing queue state machine preserves
current authority after enqueue without copying that state machine into a
second workflow or trusting a stale admission inside the Space.

### Why goal preparation is an explicit operation

The ordinary helper writes objective files and may fit an objective with a model.
A Space queue must retain its captured inference and objective storage. The
private preparation operation replaces the ordinary local helper with the real
host goal lifecycle; ordinary queues keep their existing helper and persistence
callback.

### Why preparation uses the native in-flight queue identity

The shared preparation input has objective, selection and session fields but no
item identity. At preparation the native queue has already set `sendingId` and
forbids removing that item. The private adapter supplies `queue:<sendingId>` as
the durable `queueOperationId` and initial lifecycle `changeId`. It reads no
identity from prompt text, current UI selection or a second queue. Restart
repeats the same descriptor, objective key and generation. If reordering puts
another goal ahead of an already prepared item, its later replacement change
adds the authoritative preceding generation to the same queue operation ID.
Pause and Resume retain the originating queue operation.

Reordering can reuse that operation's retained fitted objective. It cannot mint
another fitting request when an earlier generation lost its result or retained
an uncertain attempt. Those checks read the existing lifecycle history and
attempt ledger, without another cache.

### Why tick activation follows successful queue delivery

Preparation runs before the queue's briefing and prompt. An applied goal may
therefore still have an unsent item after a later delivery failure. Scoped
recovery requires that originating operation's submitted receipt in the existing
attempt ledger. Removing or taking an item, or pausing and resuming its goal,
does not supply that receipt.
The existing queue's `onPromptSent` schedules activation after successful delivery.
Activation failure is reported by the private owner's `drain`; it never converts
a successful prompt into another queue send.

The existing native-dispatch hook supplies stable admission and operation IDs.
Only a goal item's prompt or command takes the private queued-attempt boundary
in `work-goal-queued-dispatch.ts`; other operations retain the ordinary queue
transport. Fresh work, goal generation, selected model and captured Space are
checked before claim and native send. A prompt carries a stable message ID
derived from the captured target and queued operation; acknowledgement must
match that exact user record and session. The pinned command API returns void, so its acknowledged
operation ID is retained. Pending or uncertain native delivery stays queued and
cannot send again, including after restart. A confirmed receipt can finish a
retained queue entry without replaying its prompt. Only known-unsent attempts
permit another freshly admitted delivery attempt. No owned goal send falls
through to ordinary HTTP after refusal.

Pause, Resume and Stop detach the stopped audit host before applying the
transition. Late writes remain fenced by the stopped runtime and expected
registration, while shutdown drains detached hosts. Replacement activation
continues to drain the old mount before binding the authoritative current
registration. Only the existing audit host subscribes to captured Space events.
The control signal starts inside the serialized per-session operation, after
any queued prompt activation releases that owner slot. The wait for that slot
cannot expire a control before it starts.
`recover(sessionId)`
rebinds a confirmed goal on explicit startup/reconnect recovery, without replaying
preparation or enumerating global sessions. It preserves the host runtime
snapshot and existing attempt ledger. Failed preparations stay queued and have
no tick, briefing or prompt; uncertain inference cannot be repeated by retrying.
Rejected commands reconcile the still-authoritative generation; they cannot
silently retire a valid active goal.
An exact pending queued claim proven unsent can settle after Pause advances its
generation. This cleanup grants no execution and cannot settle an uncertain or
already submitted attempt. Pause therefore cannot strand that claim, and Resume
can admit a separately identified delivery. A pending Resume must finish its
existing lifecycle recovery before preparation permits any briefing or prompt.

### Why production goal preparation stays unmounted

`work-sessions.ts` still refuses `prepareGoalInCapturedSpace` with
`BOT_WORK_GOAL_UNAVAILABLE`. Only the explicit private composition replaces this
port. The running server supplies no
`workQueueHub`; no preparation HTTP route is registered or forwarded.
The opt-in conversation guard supplies individual and Space-scoped goal
projection and Pause/Resume/native interrupt controls. It selects a registration
at admission, stops and drains only that generation, and clips pending native
dispatch to the owner's lifetime. Global-list and child-event projection plus
final live/runtime proof remain with the parent before enablement.

The explicit `splitQueueAdmission` override permits captured split Space work
and its privately associated auxiliaries. It changes no queue or goal format,
native attempt identity, receipt recovery, reservation or refund. It uses the
existing root dispatch admission and placement transport. The lock order and
retained-fetch contract are in [goal lifecycle](work-goal-lifecycle.md#lock-order).

### Why native permission refresh stays at the fetch boundary

Split scope entry checks the current main, project and captured identity. Native
session verification and permission refresh happen immediately before each
captured fetch/effect, where a new revocation still refuses the request. Refreshing
native permissions both when opening a scope and again before its first request
repeats Space and OpenCode calls across the queued send pipeline and can exhaust
the delivery deadline. A retained fetch still reacquires current admission.

### Why captured transports own split dispatch admission

The queue and split adapter both guard a captured write. Marking a split transport
as `captured` makes the adapter the single owner of that revalidation; a raw
transport remains `queue`-admitted. The captured fetch still checks main/project
state, session identity, archive state and permissions immediately before the
Space request.

### Why event filtering does not read bindings asynchronously

The hub does not await subscribers. An asynchronous binding read can put an old
busy event after idle and cancel the only delivery timer. The private queue's
captured membership permits synchronous filtering in stream order; live authority
is checked again at dispatch.

### Why shutdown separates operation results from cleanup

Command callers and scoped recovery own their operation results. Shutdown waits
for those operations without reporting an already refused admission as a cleanup
failure, which would make normal Space revocation prevent host shutdown. Queue
stop and tick-drain failures still propagate after cleanup has been attempted.

## Validation

The affected risks are module contracts, private persistence and captured
runtime execution. The queue module owns the optional preparation operation;
this owner owns capture/session association and private queue composition.
`work-queue.test.js` drives the real queue with a loopback OpenCode peer and
disposable files. It covers busy/idle delivery, captured selection and payloads,
Space knowledge and goal preparation, restart, outage and revoked-access
retention, dispatch-time access changes and management without inference.
It establishes no live Space, UI reconciliation or deployment evidence.

`work-queue-goals.test.js` uses the real work/placement, queue, lifecycle,
objective route, SDK, tick and attempt owners with a controlled calculator peer.
It covers captured fitting and delivery, busy admission, stable preparation
identity, failed commits and uncertain inference across restart, scoped recovery,
revocation, generation transitions, ordinary storage fallback and event draining.
It uses no Git, real provider, credentials, account or container. These are local
composition checks; the parent owns compiler, visual/live proof and release.

`work-queue-goals.delivery.test.js` covers native initial claim/acknowledgement,
uncertain delivery across restart, void command acknowledgement, Remove/Take and
Resume without delivery confirmation, reordered prepared goals, rejected stale
commands and replacement during briefing. The two composition mutation probes
remove receipt admission and event draining separately and must go red.
The pending-Resume probe also removes its recovery step. The refund suite drives
a real Pause between persisted claim and send admission through controlled
filesystem release, and removes old-generation known-unsent settlement in a
disposable ledger to prove the cleanup.

`host-work-queue.test.js` drives authenticated normal composer requests through
the constructed local host and its real conversation guard. It covers native
acknowledgement, captured startup and reconnect recovery, an unconfirmed prepared
goal, independent auxiliary recovery, revocation, ordinary child queue conflicts,
non-goal and no-hub routing, and shared shutdown before Space transport closure.
The control uses no Git, Docker, provider or account.

`host-work-goal-controls.test.js` covers the same authenticated host's existing
session, metadata, objective and interrupt requests. The lifecycle documentation
defines its namespace, conditional pin, admission and remaining global/event
projection boundaries.

`work-queue.composition.test.js` drives real native session admission, placement,
private bindings, retained queues and the HTTP guard against controlled OpenCode
and Space-place interfaces. It covers normal composer management and delivery,
dual-owner snapshots, child outage/malformed reads, restart while unavailable,
revoked access, capture mismatch, conflicting child ownership, goal refusal and
shutdown while child synchronization is pending. These checks establish no live
container, provider, account, UI reconciliation or deployment guarantee.

`split-work-queue.test.js` composes this private port with the existing durable
queue/goal owners, real main and work locks, authenticated main execution reader
and controlled captured Space peer. It covers root/auxiliary preparation, current
admission refusals, lock waits, retained fetches, captured provider and target,
uncertain fitting recovery and stable native queue delivery.
`split-work-queue.mutation.test.js` restores local-only admission and removes
effect-time revalidation independently in disposable copies. A third mutation
keeps fitting under the execution locks and must block the concurrent-admission
control. Each changed control must fail before the original implementation passes.

`host-split-work-queue.test.js` uses the constructed split host, real held-main
admission and work owners, authenticated owner and Space peers, and the existing
ordered hub. It checks composer admission, native delivery receipt, queue and goal
reads, goal event provenance, withdrawal before delivery, startup and agent
reconnect recovery, shutdown draining, and absent-hub/owner composition.
The delivery assertions fail with the original local-only host gate.
Runtime hub injection and application proof remain with the parent.
