# Private native goal audit host

## Ownership

`createBotWorkGoalAuditHost` mounts the existing session-goal tick runtime for
one exact native Bot session, captured Space and durable goal generation. It is
an explicit private port, not a shipped goal entrypoint. It adds no timer loop,
retry policy, inference cache, public route or queue.

`work-goal-owner.ts` owns the shared lifecycle state, canonical work lock,
captured reads and attempt admission. `work-goal-runtime-binding.ts` binds those
real operations to the existing runtime's metadata, transport and audit ports.
Lifecycle commands and runtime updates share this same owner.

## Mount API

```ts
const host = await createBotWorkGoalAuditHost({
  goals,
  sessionId,
  registration: active.registration,
  events: globalEventHub,
});

await host.recover();
host.stop();
await host.drain();
```

`goals` is the actual lifecycle result. Construction checks its current binding,
reads policy from that Space and subscribes to the supplied event hub with
`{ spaces: true }`. It starts no upstream connection or server.

`recover()` uses the existing runtime recovery path with one authoritative host
metadata row. It never enumerates child history or host sessions. `stop()`
unsubscribes and stops the runtime. `drain()` joins admitted ticks, event-driven
metadata reads and existing interruption writes, including a known-unsent refund already writing at Stop.

The binding is immutable. A later Pause, Resume or replacement cannot lend its
generation to an old tick. The private `createBotWorkGoalQueues` composition
retires and drains that mount around lifecycle transitions and binds the
authoritative current registration after confirmed queue delivery. Production ownership must retire the old mount and
bind the new registration when a lifecycle transition advances generation.

## Invariants

- Only host-stamped events from the captured Space and canonical session reach
  the runtime. When an event supplies a directory, it and any nested directory
  must match the captured execution directory. A directoryless native event is
  only a wake signal; every activity, message and goal read still uses the
  captured directory. Filtering is synchronous and performs no reads for
  foreign events. The existing hub owns durable stale-turn replay ordering.
- Events wake the tick; they grant no inference authority. Session, activity,
  message, shell and job reads use the captured Space and explicit directory.
  The runtime's general transport refuses writes. Continuation alone uses the
  recorded Space SDK client after its own exact admission. Host HTTP, global
  settings and global recovery remain unavailable.
- The existing activity probe owns parent, child, job and shell quiescence.
  Failed activity remains unknown and preserves prior state through the
  runtime's existing recovery policy. No empty-state heuristic is added.
- The objective comes from the lifecycle's preparation key or existing inline
  fallback. Child goal metadata is never authoritative. Before audit, the current
  host goal, registration, objective, session and directory must match.
- The runtime supplies its completed assistant message ID in the private audit
  context. Request identity hashes the registration, effective objective and that
  message ID. The existing backend owns generation and retries; its ledger checks
  fresh work/session and exact selected-model access before every model send.
- `GoalAuditRefusedError` preserves owner/setup refusal across the checker-error
  boundary. Provider errors retain ordinary accounting and tolerance. A provider
  error name alone cannot produce this application refusal.
- Runtime writes compare the captured generation under the existing work lock.
  Conditional and transactional callbacks run inside that commit. Same-ID
  Resume, replacement, Pause or revoked access cannot accept an old completion.
- Existing audit verdicts, accounting, budgets and interruptions stay shared.
  Complete and blocked verdicts update the same host goal. Native auxiliaries
  retain independent canonical session scope.
- A continuation follows the existing persisted reservation and final tail
  check. Its attempt ID hashes the captured target, registration, reserved count
  and accounted tail. Its input digest also binds the shared prompt text,
  reserved goal snapshot and selected native model. Claim persistence precedes
  the SDK call. A pending or settled claim never sends again.
- Immediately before the SDK send, the work owner checks the same applied
  registration, active goal, exact reservation timestamp/count/tail, effective
  objective, current selected model and grant. Its lock remains held through
  native acknowledgement and receipt persistence. The transport checks the
  tick's interruption/replacement/stop predicate after placement and login
  preflight, immediately before constructing the native HTTP request.
  The interruption owner's signal also cancels a pending HTTP connection.
- The pinned SDK's `session.prompt({ sessionID, id, text })` uses the native
  prompt route and returns an inbox user record. Only that record with the exact
  requested stable message ID, canonical session ID and user type acknowledges
  submission. Its exact ID is retained in the existing attempt ledger. A child
  receipt never authorizes another operation.

## Persisted runtime metadata

The version-1 lifecycle record accepts an optional `runtime: { registration,
goal }` snapshot. Existing records without it use their applied command goal.
The parsed snapshot must match the current applied registration and immutable
goal identity, objective, file flag, token budget and creation time.
Goal payload patches preserve domain null values such as an absent token budget;
they do not apply metadata merge-patch deletion semantics inside the goal.

This snapshot stores actual progress fields and existing goal statuses.
Historical command receipts remain immutable. Current reads overlay the
authoritative snapshot. A later lifecycle command takes its base from that
current goal and clears the old snapshot when registering its transition.
Existing files need no conversion and there is no second metadata store.

A failed write preserves prior valid state. A submitted audit whose verdict
could not be saved is not repeated for the same tail. A new completed tail or
explicit generation can authorize an independent check. Uncertain inference
still blocks further inference in that generation under the existing ledger.

## Decisions

### Why continuation retains native acknowledgement

The shared runtime supplies its already composed continuation text, live tick
predicate and interruption-owner signal. The private binding uses the pinned SDK directly through the
captured Space, because the ordinary `submit(): Promise<void>` callback has no
receipt. It adds no prompt composition, timer, retry or model selection.

Application refusal before the dispatcher's native request returns `known-unsent` to the
existing interruption transaction. After that boundary, a transport error or
missing/mismatched acknowledgement records uncertainty and keeps the reservation
charged. Failure to save an actual acknowledgement leaves the durable claim
pending. Neither state can resend or refund on reconstruction. Explicit Resume
or replacement grants an independent generation; it never replays the old send.

### Why admission belongs after captured transport preflight

The captured fetch awaits placement verification, then `requestInside` awaits
Space identity and login. A predicate checked at SDK entry can become stale in
either preflight. The host-local `beforeDispatch` callback travels through this
existing transport and checks freshness and marks dispatch synchronously at the
native HTTP boundary. Requests using that callback never take the dispatcher's
401 or connection retry paths. They carry the existing interruption owner's
signal into native HTTP so Stop also cancels a connection still being opened.
Ordinary callers without this callback retain their transport behavior.

### Why cleanup has a state lock without an execution grant

Every lifecycle operation also holds the lifecycle record's owner lock, after
the canonical work lock. The interruption transaction can take that state lock
alone to refund one exact turn or persist Pause after project/Space access was
revoked. It still checks the captured registration at commit and permits no
other goal mutation. Requiring an execution grant for cleanup would strand the
reservation precisely when dispatch was refused. This path performs no Space
request and cannot enable inference.

### Why audit context includes its assistant identity

A fresh random ID on each idle or reconstruction would bypass an exact receipt.
Passing the runtime's own completed message identity keeps one logical audit
stable without another tail parser or inference loop.

### Why a directoryless Space event can wake the audit

OpenCode execution-boundary events do not carry a location. The Space event
source stamps their trusted Space ID, while the shared hub normalizes their
missing directory to `global`. Requiring that synthetic directory to equal the
captured path drops the completion signal after a resumed busy turn. The audit
host accepts it only for its exact Space and session; its tick still reads the
captured directory, and any directory supplied by the event must match.

### Why existing asynchronous writes have a drain

A known-unsent refund starts through the interruption owner after the tick sends
nothing. Status/update events also start metadata reads outside the tick.
Joining only the tick can finish while a captured owner read or refund still
holds storage locks. Tracking those already-running operations lets shutdown
await them without another timer, retry or persistent cache.

### Why controls do not wait for a stopped audit

Pause and Resume can arrive while an audit is waiting on a captured read or
model response. Stopping its host invalidates the tick, and every persisted
runtime write checks the captured registration again. A control can commit the
new generation and return without waiting for that old response; shutdown still
drains the detached host before its transports close.

## Limits before production mount

Policy is captured from the Space at binding: enabled state, checker and turn
limit. A policy change requires rebinding. A configured classifier refuses
because this unit has no captured classifier grant; it does not silently switch
providers. Production policy refresh remains with the later owner.

Private continuation composes `GoalContinuationDispatch`, generation-bound
`PersistSessionGoal`, the captured SDK prompt boundary and durable attempt
authority. Public goal activation and the native composer queue stay disabled
until real runtime proof. A crash before a known-unsent refund commits can retain
its charge; reconstruction supplies no automatic repayment or retry.

Public Pause/Resume still needs metadata-before-session-interrupt ordering and
generation-aware runtime notification/remount ownership. Startup, Space reconnect
routing, notifications and UI/child projection remain unmounted.
Native queue delivery is composed only through the explicit private
`work-queue-goals.ts` owner. Ordinary sessions keep their existing runtime. Web uses this server
boundary with public native goals disabled. Electron uses the same boundary with
no shell change. Hosted mobile and Capacitor use that same disabled public
entrypoint. VS Code has no native Bot owner.

The local risks are private owner admission and cleanup; the module contract is
the shared continuation context; the persisted contract is the existing attempt
ledger and runtime snapshot. Focused owner/runtime Vitest cases cover those
contracts. The parent owns compiler, real runtime and Docker validation.

## Validation

The focused audit-host files use the actual lifecycle, work and placement owners,
event hub, session-goal runtime, activity probe, SDK, objective storage and ledger.
Only Space wire responses, provider replies, clock and filesystem faults are
controlled. No real provider, account, credential, Git or container is used.

Cases cover verdicts; activity/access refusal with restored controls; same-ID
generation changes; native interruption; durable replay; reconstruction; failed
commits; captured policy; auxiliary scope; and stop/drain. Disposable copies
remove event-directory admission and interruption-write draining to discriminate
their probes.

`work-goal-continuation*.test.js` drives a remaining-work audit through the real
tick, reservation, native SDK prompt and host receipt. It covers revoked access,
changed selection, interruption at the native request boundary and during
placement preflight, uncertain or invalid
acknowledgements, failed claim/receipt writes, reused counts after same-ID Resume,
replacement and reconstruction. Disposable bindings separately remove claim
persistence, receipt retention, the final grant/freshness check, acknowledgement
identity/type checks, uncertain accounting and generation-aware refunds. Each
probe must reject its defective copy and pass with the original owner.

`work-goal-transport.test.js` uses the actual dispatcher and native HTTP against
a controlled loopback peer. Its allowed controls accompany refusal after login,
no 401/connection replay and cancellation while opening a connection. Disposable
dispatchers remove each of those controls separately. These tests establish a
transport contract; real Space startup and Docker proof remain with the parent.
