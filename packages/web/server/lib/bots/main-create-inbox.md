# Private main-chat create inbox

## Ownership

`createBotMainCreateInbox(executionOwner, { onPending })` reuses the existing
isolated inbox's durable pending, wait, abort and immutable-settlement mechanics
under `<agent dataDir>/bots/main-create-inbox`. It performs no work creation,
placement, item admission, prompt dispatch or publication.

Only trusted local agent-tool composition calls
`inbox.request({ sessionId, callId }, parameters, { signal })`. The caller and
call ID must come from the authenticated runtime's `callerSessionId` and
`contextCallId`, never action parameters or a selected context-session override.
There is no HTTP submission operation.

The agent loads the existing ready main execution receipt for that exact
session ID, checks its registered setup project and verifies the canonical
native root, directory, Bot marker and lead time. Archived and allocating
sessions refuse. It separately checks registration of the requested work
project, without treating that registration as a Bot grant.

Parameters accept only the native main-root create shape: required `projectId`
and `prompt`, optional `action: session.create`, title, model, agent and variant,
optional `ownWork: false` and `returnResult: true`. Omitted fields remain omitted.
Paths, submitted caller identity, metadata, permissions, other actions and
arbitrary IPC fields are refused before persistence.

## Private transport

`createBotExecutionServices` constructs one inbox and shares it with its trusted
main-create callback and `createBotMainExecutionHandlers(executionOwner, inbox)`.
`main-create-pending` and `main-create-settle` use the existing authenticated
`BOT_SERVICE_ROUTE` POST operations and checked request-association envelope.
Standalone main handlers without an injected inbox still refuse these operations
with `BOT_MAIN_CREATE_INBOX_UNAVAILABLE`. No new listener is created.

In `AGENT_SERVER`, the existing authenticated agent-tool callback passes native
`session.create` to `execution.handleMainCreate(input, context, ordinary)`.
Only an authoritative missing execution receipt reaches the unchanged ordinary
control service. Malformed, allocating, mismatched, archived or unreadable main
associations throw without falling through. Claimed mains require matching
`callerSessionId` and `contextSessionId`, plus `contextCallId`; request parameters
cannot supply these values. The managed plugin supplies the caller and call ID
from OpenCode context through its existing per-child authenticated callback.

The callback's preliminary directory hint also comes from the private main
receipt for claimed callers. It performs no SDK read before `handleMainCreate`
registers cancellation. Only callers with no main record use the ordinary
control-service resolver; its existing behavior remains unchanged.
`createBotMainCreateCallbacks` binds these two paths together for both production
managed-tool construction and its controlled composition test.

The shared inbox writes its request before the agent metadata owner persists
`openchamber.botMainCreatePending = requestId`. That field is a wake hint. It
does not authorize the front door to create work or replace its mapping.

The front door uses `createAgentBotMainCreateInbox` through the private
`createOwnerBotMainSessions(...).inbox` capability:

- `pending(botId, options?)` loads the owner's current ready capture, current
  enabled Bot and setup-project access, then checks `main-read` against the
  saved address. It pulls that capture's page and checks that the current owner
  capture still matches before exposing requests.
- `settle(botId, { id, request, reply }, options?)` repeats that admission and
  requires the exact current main capture before sending settlement.

The private namespace remains refused to front-door UI clients. Neither an
agent wake nor an agent snapshot supplies front-door mapping authority.

## Private front-door consumer

`createOwnerBotMainCreate({ dataDir, mains, readBot, listProjects, create })`
is an unmounted owner port. Trusted startup and reconnect composition calls
`recover(options?)`; a trusted wake calls `pull(botId, options?)`. Both accept
an abort signal. Construction starts no listener, timer, session or inference.

Both methods return `{ reschedule: boolean }`. A pull settles successive
authenticated pages until an empty page, a failure, or its budget of 16 pages.
The budget applies independently to each current main during recovery.
Unacknowledged local receipts are also replayed on the first page, including
when that page is empty. Their existing immutable results remain authoritative.

`reschedule: true` means the page budget was reached before observing an empty
page; the next pass may find nothing. Future startup/reconnect/wake composition
must coalesce another asynchronous recovery pass when it receives that result
and retain wakes received during a pass. A successful `reschedule: false` clears
only the work that pass observed, never a newer wake.
After a rejection, retain the recovery obligation and retry the complete set of
current mains when the failed transport or authority is restored. A rejection
must not discard a successful main's possible need for another budgeted pass.
The consumer owns no retry timer or background scheduler.

`mains` is the private `createOwnerBotMainSessions` capability. Its
`readyCaptures()` enumerates retained ready mappings, and `withCurrent(capture,
operation)` holds the mapping owner's lock while checking the complete exact
capture and running the operation. Agent hints never enter that registry.
Pull and settlement still use its existing authenticated `inbox` capability.

Before calling `create`, the consumer retains the exact call under
`<owner dataDir>/bots/main-create-receipts`, then rechecks the enabled Bot and
unique current registrations and grants for both setup and requested work
projects. The required callback receives only that exact parsed request,
the current Bot and registered project, plus cancellation options. It returns
`BotMainCreateResult`. The callback owns native placement and creation; an
unsupported placement must refuse. There is no default creation callback.
The independent [split Space callback](split-work-create.md) composes this port
for read work, without mounting it or enabling host or correction execution.
Native control errors retain their bounded Bot code and status. Errors carrying
partial creation or a created session report uncertainty; their payloads stay private.

The consumer reuses the shared native inbox receipt schema and existing
adapter's atomic writes and per-call owner lock. Its settled receipt adds an
acknowledgement flag. Bounded request and reply schemas retain omissions and
native partial success, including prompt errors and unscheduled result delivery.
No receipt is evicted. The new namespace needs no conversion of existing inbox,
Space delegation or main mapping records.

- A failed initial receipt write starts no native creation.
- A failed result write leaves the dispatching receipt. Reconstruction settles
  `BOT_MAIN_CREATE_OUTCOME_UNKNOWN`, without invoking creation again.
- A committed result precedes remote settlement. A failed or lost acknowledgement
  retains that result locally, even if the agent's pending page is already empty.
  Recovery repeats the exact settlement and records acknowledgement afterwards.
- Cancellation after creation starts retains a compact unknown outcome unless
  the callback returned a valid native result. Settlement can finish on recovery.
- A replaced mapping cannot execute or settle an old capture. Old receipts remain
  retained without being adopted by its replacement.
- A call failure preserves completed calls and does not prevent other calls in
  the same page from progressing. Recovery also attempts other current mains,
  then reports collected failures. A failed page prevents another page read for
  that main in the same pass.
- A nonempty page containing only call IDs already acknowledged in the pass
  fails with `BOT_MAIN_CREATE_NO_PROGRESS`. Every entry still passes through
  immutable receipt comparison, so changed input retains its existing refusal.
  A later recovery can resume from disk when the peer returns current pages.

## Invariants

- The request contains the agent-read main capture and exact original create
  parameters. Its immutable identity is the existing canonical digest of
  `{ sessionId, callId }`. Changing input, capture, identity or settlement
  refuses; copying another call cannot settle the original.
- Persistence precedes the wake hint. A failed wake or cancelled local waiter
  preserves pending input. Pull is repeatable, and reconstruction reads the
  same records without allocating another identity.
- Pages contain at most 100 pending requests for one exact main capture, with
  canonical, unique identities. Whole entries are selected within the encoded
  response byte cap, including the association envelope. Text is never clipped;
  remaining calls stay pending for subsequent pulls after settlement. A single
  unrepresentable entry is an explicit error, never an empty success.
- Settlement succeeds only for a previously captured request. Repeated exact
  settlement is acknowledged; changed success or refusal is rejected.
  Settled replies replay from disk after reconstruction, without another
  wake or work effect.
- Success uses a strict compact native creation result: session ID, directory,
  dispatch booleans, optional project/title/selection/goal/error fields and
  explicit pending or not-scheduled result delivery. It cannot name the
  calling main as the new session or name another requested project. Failure
  contains only bounded Bot code, status and state. Generic JSON, metadata
  and permissions are not part of this result contract.
- Each waiter belongs to its constructing inbox instance. Composition must
  abort old local callers before replacing that instance; a restarted caller
  reuses the same captured call identity to read its durable settlement.
- The execution service combines the callback's existing abort signal with its
  own shutdown cancellation and drains admitted main calls before transport
  shutdown. Cancellation also reaches the canonical SDK session read. Expected
  cancellation is not a cleanup failure, and pending captures remain durable.

New agent main receipts pin their agent-derived execution directory before
native creation. Production passes the configured agent Chats root, so new
mains live in `OPENCHAMBER_CHATS_DIR/bots/<Bot hash>`. Retained receipts keep
their pinned directory after a configuration change. Receipts from before
directory pinning have an explicit compatibility rule: their address is the
previous `<agent dataDir>/bots/home/<Bot hash>` layout. Neither format accepts
a caller-supplied path, and neither path rule can replace a failed real session.

## Decisions

### Why creation and its directory hint share one callback adapter

The managed tool resolves a directory before dispatching its action. Calling
the ordinary SDK resolver there would put a claimed main's read outside the
execution service's cancellation and drain. One narrow adapter keeps that
preflight on the private receipt and the canonical read inside admitted creation,
while ordinary callers retain the existing control-service path.

### Why the main receipt and owner mapping have separate checks

The agent receipt binds a local caller to its execution session. It cannot
choose the front door's current main or grant project access. The front door
checks its private ready mapping and the exact returned address before pulling
or settling, so an old ready execution receipt cannot take over a replacement.

### Why this inbox does not create the work

The execution inbox owns durable calls and replies. The separate private owner
consumer checks current Bot/project authority and retains a receipt before its
required native callback. Placement remains the callback's responsibility,
so consuming a call cannot silently choose a host backend.

### Why owner acknowledgements remain discoverable locally

An agent can commit settlement and lose its response. Its next pending page
then omits the call. Retaining an unacknowledged settled receipt lets startup
repeat settlement with the original result, without creating another session.
An interrupted dispatching receipt has no confirmed result and always settles
explicit uncertainty.

### Why recovery yields after a bounded number of pages

The bounded pending protocol has no snapshot cursor separating an old backlog
from concurrent production. Reading until empty alone could keep one recovery
running forever. A budget of 16 pages bounds each pass, and its explicit
reschedule result lets trusted composition continue a larger backlog without
requiring another agent wake. A repeated acknowledged page is a failure rather
than a reason to spin or report completion.

## Integration and validation

The agent callback and private operations are composed in `AGENT_SERVER`.
`chat-sessions.ts` still disables public split main chats. The front door must
still mount the private owner consumer at startup/reconnect and trusted wake
composition and supply a placement-aware native callback. Unknown outcomes need
authoritative reconciliation outside this port and never repeat creation.
User dialogue, purpose/admission, queue and page/result routing remain parent integration.
This inbox adds no polling or independent lifecycle owner.

Web, Electron, hosted mobile and Capacitor retain their existing unavailable
split-main behavior. VS Code has no Bot backend. Legacy item and Space inboxes
keep their own schemas, storage and routes.

This is a private module, persistence and authenticated process contract.
`main-create-inbox.test.js` runs the real mapping owner, execution access,
shared inbox mechanics and private transport with disposable authentication,
temporary files and controlled loopback peers. It covers round-trip, exact
replay, wake failure, abort and reconstruction, association refusal, bounded
inputs/results and the standalone unavailable response. It proves no work creation,
model turn, user dialogue, container isolation or live account access.

Run `bun run --cwd packages/web test server/lib/bots/main-create-inbox.test.js --maxWorkers 1`.
`owner-main-create.test.js` composes the private consumer with the real mapping,
inbox and authenticated transport using disposable files and controlled peers.
It covers exact once-only creation, partial native results, lost acknowledgement,
current grants and mappings, failed receipt writes, cancellation, immutable
input and partial settlement failure. A two-entry limit over the real
authenticated inbox reproduces a backlog spanning several pages, unavailable
settlement and stale repeated pages. Continuous arrivals exercise the finite
budget and safe continuation after reconstruction. Its native callback is controlled; it
proves no hosted placement, live model, provider operation or public enablement.
Run `bun run --cwd packages/web test server/lib/bots/owner-main-create.test.js --maxWorkers 1`.
`agent-execution-main.test.js` additionally invokes the materialized managed
tool through the real authenticated callback and execution service, then
settles its shared inbox through private HTTP. Its ordinary case uses the real
control and session services against a controlled OpenCode peer. It covers
configured and retained placement, receipt/read failures, caller context,
callback abort, shutdown and disk-backed reconstruction. No production account,
live model, Space placement or public split-main dialogue is exercised.
Run `bun run --cwd packages/web test server/lib/bots/agent-execution-main.test.js --maxWorkers 1`.
The parent owns broad compiler and runtime integration checks.
