# Front-door current main sessions

## Ownership

`createOwnerBotMainSessions({ dataDir, upstream, readBot, listProjects, select,
now? })` is the private front-door owner. It exposes `ensure(botId)`,
`read(botId)` and `botFor(sessionId)` over the authenticated
`createAgentBotMainSessions` execution adapter. It creates no item, local
OpenCode client, route, queue, tool callback or coordinator.

Its `inbox.pending(botId)` and `inbox.settle(botId, settlement)` capability
uses those private ready records for the unmounted
[main-create inbox](main-create-inbox.md). It performs no work effects.

`readyCaptures()` enumerates only private ready capture requests for trusted
recovery composition. `withCurrent(capture, operation)` checks the entire
capture under the same per-Bot owner lock used by `ensure` and holds it through
the operation. The private main-create consumer uses this port before native
creation and settlement, so replacement cannot interleave with either operation.
Neither method creates or replaces a main, probes the agent, or grants access.

The owner selects the first currently registered project to which the enabled
Bot has access. `select(projectId, bot)` supplies its model and agent selection;
the parent can adapt the existing investigation selection operation. Project
paths remain opaque owner registry values and never enter the main execution
request. The agent still derives its own execution directory and permissions.

## Invariants

- Private records stay in `<dataDir>/bots/main-sessions/`, keyed by Bot ID,
  under the existing adapter's atomic writes and per-Bot owner lock.
  Version 1 is a discriminated `allocating` or `ready` record with the captured
  project ID and `allocateBotMainSession` allocation. Only `ready` also stores
  the checked execution address.
- Allocation is persisted before the first agent call. Selection and title
  are not recomputed after an interrupted call. Repeated opens, concurrent
  owner instances and reconstruction use the captured identity.
  The enabled Bot's current name and mission travel separately on each existing
  ensure, adoption and sync call. They never change the version-1 owner record,
  captured title, migration digest or session identity.
- The ready write follows a successful associated execution reply. Failed
  allocation writes start no execution; a failed ready write retains the
  allocation and an already created session for the same-identity retry.
- A ready open probes the exact capture through `main-read`. Its session ID,
  lead time and directory must equal the saved address. A live session is
  synchronized through `main-sync`, whose address must also match. Agent
  responses cannot replace a ready mapping or change its directory.
- Only an exact successful probe with `archived: true` authorizes replacement.
  Replacement selects a current accessible registered project and persists a
  new allocation before execution. Its lead time is at least the previous
  lead time plus 1, even if the clock stopped or moved backwards.
- A failed probe, missing real session, lost agent connection, revoked access,
  malformed reply or missing execution receipt preserves the ready mapping.
  This increment deliberately does not replace a deleted ready session: the
  private port does not provide a checked absence result.
- `read` reads durable mapping state only. It returns the ready address, even
  during an agent outage, and null for no record or an allocating record.
  Persistence errors throw. It is not an availability probe and never decides
  replacement. `ensure` makes that decision from the separate successful
  archive result; it never converts remote failure into absence.
- `botFor` resolves only current ready records. An allocating replacement has
  no advertised main, and the replaced ID stops resolving. This lookup does
  not authorize inference, tools or project access.
- A legacy local `{ capture, state: 'ready' }` record is adopted under that same
  owner lock. Its exact capture supplies the Bot, root session ID, lead time,
  selection and title; migration never calls `select` or allocates an identity.
  A current enabled Bot grant to a uniquely registered project is required.
  The authenticated `main-adopt` input carries the captured identity and a
  digest of the saved directory. Relocation additionally carries only the exact
  installer-owned association read from `bots/main-migrations/<Bot-key>.json`;
  there is no caller-selected path or transcript input.
- The agent matches that digest only against its locally derived configured
  Chats and legacy `bots/home` addresses. It verifies the existing native root,
  Bot marker and lead time and completes ordinary main permissions and knowledge
  synchronization before storing a ready execution receipt. Missing, archived,
  mismatched or unavailable sessions cannot enter the creation path.
- An account relocation association binds the entire original ready record,
  its source-directory digest, the independently expected destination and stopped
  database/tree copy digests. The owner checks it against the still-current local
  record under the same owner lock. Without that association, only the existing
  same-address path is available.
- For relocation, the agent independently derives and compares the destination,
  reads the native root through that safe SDK context, and requires both native
  and application archive checks. It never opens a source configuration.
  Only ENOENT or EACCES when checking the exact source permits native move;
  a reachable source refuses with `BOT_MAIN_RETAINED_SOURCE_AVAILABLE`.
  An absent archive reader refuses with `BOT_MAIN_ARCHIVE_UNAVAILABLE`.
- A `relocating` agent receipt precedes `session.move`. It binds the request,
  registered project, destination and installer association. An identical retry
  can prove that root already arrived at the exact destination and skip move.
  It cannot adopt an already-moved root with no matching receipt or accept a
  third directory. Normal ensure, same-address adoption, read, sync and tool admission refuse a
  relocating receipt.
- Conversion atomically replaces only this Bot's local owner record after an
  associated reply with the exact saved session ID and lead time, and either
  the saved directory or the installer's independently expected destination.
  Failed execution, interrupted acknowledgement and failed owner writes preserve
  the old bytes. A retry reuses the same capture and matching agent receipt;
  a different receipt is never overwritten. Successful permissions or knowledge
  synchronization remains valid after a failed acknowledgement.
  A successful move remains at its destination after a later sync or write
  failure; the original owner bytes stay valid for that same-identity recovery.
  Application/native archival and registered-project identity are rechecked
  before the ready receipt, and owner Bot grants are rechecked before conversion.
- Local allocating records refuse with `BOT_MAIN_RETAINED_NOT_READY`, without
  probing or guessing whether an earlier creation finished. Unsupported derived
  placement refuses with `BOT_MAIN_RETAINED_DIRECTORY_UNSUPPORTED`; an exact
  native missing result reports `BOT_MAIN_RETAINED_SESSION_MISSING`. These
  blockers preserve the local record. Until adoption succeeds, local records
  are absent from `read`, `botFor`, ready capture recovery and inbox admission.
  Other Bots' legacy records are parsed but neither converted nor advertised.

## Decisions

### Why the existing mapping namespace is retained

A new namespace could silently create a second main beside a copied local
mapping. Reading both formats in the existing namespace allows a ready local
record to replace only its private association after the real retained
conversation is verified. Adoption has its own absence-refusing operation,
separate from normal ensure's creation branch. The local owner's format and
behavior remain unchanged. Construct only one of these owners for a data directory.

### Why retained placement is compared by digest

Same-address adoption compares the digest against 2 locally derived addresses.
An account move instead binds that original digest to the installer's exact
ready capture and independently expected destination. The reply association
covers that full request, and the owner checks the new address separately.
Model metadata, child events and agent-local current-main mappings establish
no owner association.

### Why a completed move is verified before retry

Native move preserves original history but appends `location-switched` and
`idle` records even when repeated to the same directory. A pinned relocation
receipt and exact native destination allow recovery without duplicate move
records. The flow never recreates or imports the conversation.

### Why unavailability preserves identity

Failure to read the agent cannot establish that its session disappeared.
Keeping the current capture allows restoration of access or connectivity to
reuse the original chat. Allocation recovery belongs to this owner, while the
agent retains only execution receipts.

## Integration boundaries

The constructed split host now supplies this owner to the existing authenticated
main discovery/ensure routes, as described in [host-composition.md](host-composition.md).
Web, Electron, hosted mobile and Capacitor use that server contract; VS Code has
no Bot backend. The following list records the broader integration requirements;
the host composition document tracks the mounted ports and remaining gaps:

- Mounting the private `createOwnerBotMainCreate` startup/reconnect/wake port
  and supplying its placement-aware native creation callback. Its current
  target-project admission and durable call receipts remain unmounted.
- Ordinary user prompt and control admission, Bot purpose and main guidance,
  transcript/session routing, queue and result-delivery lifecycle.
- Native work placement and page-answer routing that use the recorded
  backend and refuse an unavailable association.
- Completion of the stopped installer's exact copy and association phase
  described in [host installation](../host-install/DOCUMENTATION.md).
  The trusted ready local record stays in the front door's existing namespace;
  its selected project grant must remain uniquely registered on both sides.
  An installer's new Chats destination must agree with the agent's configured
  Chats root. No inherited old `OPENCHAMBER_CHATS_DIR` may override that placement.
  A lost acknowledgement retries against
  the original registered project; changed grants or registry selection may
  refuse the existing receipt and require restoration of that association.
- The combined compiler and full dialogue runtime proof before split enablement.

The agent runtime supplies its trusted `OPENCHAMBER_CHATS_DIR` to main
execution. New execution receipts pin the derived Chats address before
creation; existing receipts retain their saved directory, with the explicit
pre-pinning `bots/home` rule documented in
[main-create-inbox.md](main-create-inbox.md). The front door never supplies
an arbitrary replacement for that path.

The precise composition seam is `createOwnerBotMainSessions` with the front
door's data directory, authenticated upstream and authoritative Bot/project
readers. Its migration reader is private and automatic; it must not read an
agent-side mirror. Agent `createBotExecutionServices` already owns the private
operation registry and receives `dataDir`, `chatsDir`, the existing guarded
`clientFor`, knowledge runtime and an authoritative `isSessionArchived`.
Parent `server/runtime.ts` composition must supply that archive reader and
mount the owner only after installer completion and combined integration proof.
This increment does not edit or enable that runtime composition.

## Validation and risks

This is a private module, persistence and process contract. The front door
owns the mapping and selection; the existing agent port owns native execution.
There is no shared UI or public route change. `owner-main-sessions.test.js`
uses temporary storage, the real adapter and execution owner, normal UI
authentication and controlled loopback OpenCode and instruction-store peers.
It covers persistence before execution, repeat/restart, exact archive
replacement, unavailable and missing sessions, ready-write failure,
association refusal and malformed or unsupported local records.
`owner-main-retention.test.js` seeds a real local owner record and controlled
native transcript, then adopts it through the existing authenticated owner and
agent fixture. It covers both derived placements, concurrent opens, owner and
agent reconstruction, interrupted acknowledgement, failed conversion writes,
identity and grant refusals, missing sessions, knowledge failure, conflicting
receipts, unchanged allocating-receipt recovery and unrelated retained Bots.
`owner-main-relocation.test.js` uses associations produced by the real offline
copy owner with the existing authenticated service fixture. It covers Chats
and legacy placement, original history, single-move recovery after lost native
or service replies and knowledge failure, archival, missing archive authority,
source availability, conflicting receipts and capture/grant refusals.

Run `bun run --cwd packages/web test server/lib/bots/owner-main-sessions.test.js --maxWorkers 1`.
Run the retention proof with `bun run --cwd packages/web test server/lib/bots/owner-main-retention.test.js --maxWorkers 1`.
Run relocation with `bun run --cwd packages/web test server/lib/bots/owner-main-relocation.test.js --maxWorkers 1`.
The existing port suite uses the same controlled fixture. These tests establish
no live account, model turn, tool callback, browser UI or container isolation.
The parent owns the combined server compiler and later runtime integration.
