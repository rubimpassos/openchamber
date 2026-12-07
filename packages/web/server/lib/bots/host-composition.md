# Bots server composition

## Ownership

`host.ts` constructs the production coordinator and its adapters. `host-owners.ts`
selects local credential owners or separated execution services;
`host-authority.ts` retains current question and Discord recipient authority.
`host-checkouts.ts` owns the composition's isolated adoption and signed-proof
mapping. `host-stages.ts` routes stages through captured placement.
`host-lifecycle.ts` owns readiness, recovery, observed work and shutdown;
`host-events.ts` owns event filtering and coalesced token accounting.
`host-child.ts` constructs the child-only inbox, re-exported by `host.ts`.
`host-api.ts` owns public mutation gates and placement-enriched responses.
`host-sessions.ts` owns the live bot-session index and dedicated notice queues.
`chat-sessions.ts` composes native main/work chats. `work-sessions.ts` binds
their private project scope before prompting, admits bounded controls and
rechecks native, session-service and queue inference without an item coordinator.
`host-contracts.ts` derives the private composition inputs from those owners.
The root server supplies existing runtime dependencies and registers this
composition through `feature-routes-runtime.js`. Source imports keep emitted
`.js` paths for source resolution and packaged execution.

`createBotsHost` accepts private `splitMain: SplitBotHostPorts` from
`host-split.ts`: authenticated `upstream`, the owner's current `isSpaceSession`
predicate and a `results(owners)` factory. It constructs one existing split owner
beside the existing work owner, then calls that factory with the exact main/work
owners and current definition/project readers. Deferred result registration,
`mainFor` and native-checkout ports break the construction cycle without another
owner. Native placement reuses production `createBotWorkSpacePlacement`.
Separated execution constructs no local main or checkout owner.

The existing authenticated public `GET /api/bots/:botId/chats` and
`POST /api/bots/:botId/main` routes use that constructed split owner's `read`
and `ensure`. Both require host readiness when the split owner is present.
Discovery returns only the acknowledged durable address; `mainChat` reports
the mounted capability, not current grants or agent health. A disabled Bot,
withdrawn grant or missing registration retains its acknowledged discovery
address, while ensure refuses through the existing private owner admission.
An unmounted split owner retains null discovery, `mainChat: false` and the
501 ensure refusal. Local main composition and `takeOver` are unchanged.
Ensure reuses selected-project admission, authenticated exact receipts and the
existing `main-migrations`/`main-adopt` path for a retained legacy identity.
It creates no legacy item and supplies no caller-selected directory.

The shared host lifecycle loads that collector and calls split recovery once at
startup. `runtime.ts` binds the authenticated control reader's
`onBotMainCreatePending` to `wakeMain` with `{ origin: 'agent', spaceId: null }`,
and its control-ready callback to `reconnectMain` with the same context.
Ordinary OpenCode reconnect retains artifact recovery and does not recover the
main again. Space reconnect reconciles results. The existing watcher supplies
placed events through `processSplitPayload`, with its subscription Space ID and
origin. Payload labels supply no authority. Unknown mains, wrong contexts and
known Space session IDs cannot wake a main.

Shutdown closes split owner and result admission before awaiting either. Host
stop joins them before the existing server frame closes Space and agent
transports. Local work queues share that lifecycle instead of an outer wrapper.

Local native artifact wakes, finite startup/Space reconnect recovery and transfer
draining are composed beside legacy artifacts, as described in
[native-artifacts-host.md](native-artifacts-host.md). The local owner also
supplies authenticated retained reads to the shared chat viewer. Separated
execution does not yet mount a native artifact owner.

`runtime.ts` supplies that factory through `createSplitBotResults`. Ordinary
front-door `dispatchResultsRuntime` remains null. The dedicated collector stores
only `<dataDir>/bots/split-results/dispatch-results.json`; it never restores or
imports the ordinary historical results file.

Each source operation rechecks the private work or auxiliary binding, its recorded
root, current main relationship,
enabled Bot, unique current project registration and unchanged source
path. Isolated work resolves the existing captured Space backend and verifies its
backend ID. Reads within one resolution retain the exact source/root fingerprint.
The native source record must still name its recorded ID and captured directory
with no native parent. An auxiliary also needs its independently checked native
root address. Private auxiliary ownership supplies the collector's ownWork link;
child metadata cannot establish or redirect it. Work roots remain single-result
sources.
Acknowledged non-Space work resolves the split owner's authenticated
[agent result source](split-agent-result-source.md), which retains the canonical
execution directory separately from the registered path, verifies native
Bot/project/main identity and holds current-main admission around its reads.
Missing or unavailable sources refuse; none select local OpenCode. Fresh read
admission belongs to the dedicated adapter outside the work owner's ordinary
inference gate. The work owner supplies the captured native backends.

Agent main receivers resolve through the current split main's `mainFor` and
`receiverFor`. Their existing archive/read/send operations recheck the current
mapping, enabled Bot and selected registered project grant. `beforeWake` repeats
that admission immediately before resuming delivery. Sending also repeats source
admission and the exact source-to-main relationship. Missing or refused receivers
retain the pending result and its saved message ID. Space sources cannot provide
receiver operations. Auxiliary results instead resolve the separately admitted
recorded work-root receiver described below.
The independent main receiver also admits acknowledged non-Space work under
current grants and its captured registered path. Creation registration uses
non-reentrant current owner reads because the caller already holds the main lock;
source resolution acquires that lock only when collection starts.

The collector exposes only the existing `load`, `processPayload`, `reconcile`,
`register` and `stop` lifecycle, plus existing diagnostics. It has no `start`
subscription entrypoint and refuses generic transport/subscription fallback.
Host startup and reconnect share the collector's idempotent load and existing
timer reconciliation. No second event reader is created.
The runtime forwards accepted agent and Space events with their trusted
subscription context. `host-split.processPayload` resolves an agent event
without Space placement as `agent:<upstream origin>` and resolves a Space
event by its subscription's Space ID. Startup and reconnect reconcile missed
completion. Translated payload labels establish neither origin nor placement.
Public main discovery/ensure use the separate chat composition above. Complete
runtime parity remains with the parent's final integration.

The existing authenticated front-door `conversationGuard` receives the split
owner's `admitMainSession(sessionId)` callback. It holds the current capture
through its existing lock, uses authenticated `main-read` to verify the actual
native root/address and archive state, then rechecks the enabled Bot and selected
registered project grant. Unknown sessions retain existing work/legacy/native
paths; a failed known main refuses. Admission never ensures or replaces a main.

Direct `POST /api/session/:id/prompt`, `/command`, `/synthetic`, `/model`,
`/agent`, `/interrupt` and `/view` retain the agent's native route and unread
request body. Every supplied directory must match the verified mapping, and a
Space address refuses. These cover ordinary composer selection, context,
prompt/command, Stop and viewed-state updates. Native schemas still own the
bodies; the owner adds no parser or payload projection. Reads retain their path.

Known-main queue mutations, general PATCH/DELETE, move, metadata, fork, shell,
compaction, experimental and other per-session writes refuse before forwarding.
The separate `renameMainSession` callback admits only `PATCH /api/session/:id`
with exactly one string `title`. The guard parses only an authoritatively known
main's body, rejects additional fields and binds the verified directory before
calling the owner. The owner holds its canonical current-main lock through a
fresh native read, enabled Bot and registered project-grant recheck and the
direct authenticated Agent bridge write. It reconstructs only `{ title }` at
the captured native ID and directory, preserving native status and response body.
It does not refresh purpose, replace a main or interpret display metadata.
The host supplies the callback beside `admitMainSession`. Ordinary session
bodies remain unread by this guard.
Global archive/unarchive routes carry target IDs outside this path-only guard.
`runtime.ts` supplies the required split owner to `createFrontDoor` as
`mainSessionArchive`. Front-door construction fails if that owner is absent.
The split owner's `mainFor` returns null only after successfully checking the
current mapping; an unavailable owner refuses.

With the port, only Agent-owned POST `/api/openchamber/sessions/archive` and
`/api/openchamber/sessions/unarchive` use the shared existing batch parser.
Explicit or directory-addressed Space requests retain the Space dispatcher.
Each known current target is mutated through `archiveMainSession` while its
canonical owner lock remains held. Each supplied header, query or body directory
must match that main. The owner calls the authenticated Agent's existing parsed
archive leaf with that one exact ID and captured directory. It never forwards
the original known-main batch or sends a raw native PATCH.
Contiguous ordinary targets retain the Agent batch owner. Work is bounded to
6 groups, and results retain request order, duplicates and individual failures.
One refused main cannot block ordinary companions. Per-session metadata/links,
queue and other control updates retain their existing refusals.

Archival changes no owner mapping. While archived, inference and resuming
results stay unavailable; existing non-resuming result recording is unchanged.
Explicit restore before replacement makes the same current capture active again.
An `ensure` that instead observes it archived may replace it as before. Both
operations use the same owner lock. Restoring a replaced transcript never
restores its mapping or Bot authority, and no history registry is inferred.

The same guard admits direct native follow-ups for an existing split Space work
root through `work.admitDirectNative`. It reads the immutable work and placement
records, requires their exact root, parent, Bot, main and Space address, and
verifies the saved main identity through `split.admitMainSession`. The existing
split project admission rechecks the enabled isolated Bot, unique project
registrations and current grants. The captured provider must still have an
explicit Bot grant. Placement reuse retains current Space verification and
native checkout resolution. No work lock spans that resolution.

Direct native `/prompt`, `/command`, `/synthetic`, `/model`, `/agent` and `/view`
POSTs retain their unread bodies and existing authenticated Space dispatcher.
All supplied directories must equal the recorded execution directory. Admission
refreshes the current restricted native profile, rechecks authority after the
native read and profile write, and refuses archived roots or unavailable
placement. Local work retains its existing admission. Legacy control, queue,
goal and inference admission still refuse split work. Work discovery and
ensure remain outside this main-only public binding.

Acknowledged non-Space agent work has a separate guard branch through
`split.admitAgentWorkSession`. The split owner's `withAgentWorkCurrent` holds
the existing current-main lock and supplies the acknowledged binding, current
Bot and unique setup/work registrations to `createAgentBotNativeWorkAdmission`.
That adapter owns effect authorization before and after its authenticated
`native-work-admit` call. The Agent checks its retained acknowledged receipt,
native root, canonical registration and archive before restoring the exact
read-only creation profile. A result read grants no dispatch authority.

The agent branch accepts the same native main composer actions, including
Stop. It uses the saved canonical directory and rejects every conflicting
header/query or Space address. Its original body reaches the existing native
handler unread. Unknown ordinary sessions retain their path; known failed
agent admission never falls through. Per-session PATCH/DELETE, move, metadata,
fork, shell, compaction, experimental and queue writes remain refused.
No runtime, public discovery/ensure, Space admission or result serializer is
changed by this binding.

Page-answer forwarding reuses that same current captured-work admission for
split roots. The front door's optional `answerPlacedPage` port consumes the
host's existing method after the ordinary render-answer route parses the request.
The shared UI's `answerRenderedPage` sends `/api/openchamber/render/answer`
without a Space prefix or directory header. Private work and placement records
choose the exact child; body directories and display markers supply no authority.
The original child `createPageAnswers` instance settles its own session/call key
and retains cancellation. No page waiter is created on the front door.

The parent mounts this private port in its existing `createFrontDoor` call:

```ts
answerPlacedPage: (answer) => {
  if (!botsHost) throw new OpenChamberControlError('The Bot host is not ready.', 503);
  return botsHost.answerPlacedPage(answer);
},
```

That callback belongs after owner authentication, alongside the existing
conversation guard and before generic agent forwarding. `runtime.ts` is unchanged
in this increment, so its actual app mount and proof remain with the parent.
Only an unknown/non-placed answer returns null and retains the original agent
page owner. Known placed admission or child failure throws and never falls
through to an ordinary page owner.

The work inbox now uses the shared captured native creation sequence for an
exact privately recorded split Space root. The existing host pull and recovery
methods select that consumer; their local callback is unchanged. It verifies the
connected Space and recorded root before the inbox read, repeats current-main,
project and placement admission before native operations, and reuses the existing
delegation receipts. Native ownWork metadata and denials remain creation-owned.
The same dedicated collector admits its exact private auxiliary source and a
separate recorded work-root receiver. Its factory receives `admitWorkWake`
from the existing `work.admitDirectNative` and current-main owner. That port
refreshes the root's current profile before a resuming send; association and
archive state are checked again afterwards. An archived root records without
waking. Native child metadata cannot establish lineage or select a receiver.
Result-only transport retains Space verification independently of the active
native-checkout gate, allowing archived correction roots to receive without
waking. Any waking delivery still uses normal checkout-backed admission.
The source, receiver and followed-turn contract is in [split-work-create.md](split-work-create.md).

Auxiliary listing/send/archive admission and auxiliary
direct POSTs remain outside the root-only split admission. Deferred answers,
sharing and publication gain no capability. Stop and reads
retain their native paths; this increment does not add queue, goal, title,
metadata, move or batch archive admission.

The risks are private module composition, a separate persisted collector
namespace and runtime lifecycle. Existing package exports, wire shapes and stored
formats do not change; there is no migration of ordinary entries. Host lifecycle
owns recovery and draining, subscriptions own provenance, work owns placement,
and the dedicated adapter owns fresh result admission.
Existing-main HTTP admission is a private module/transport contract with no
stored-format or public endpoint change. Its native body remains unparsed until
the agent's existing handler.

| Runtime | Split main behavior in this increment |
|---|---|
| Web | Constructed split owner serves public main discovery/ensure after readiness, with existing native composer admission. |
| Electron | Same shared-server main routes and admission. |
| Hosted mobile | Connected server's main routes and admission. |
| Capacitor mobile | Connected server's main routes and admission. |
| VS Code | No Bot backend or split composition. |

The private `correctNativeWork(sessionId)` method composes native correction
through the actual work-session owner, its stored native placement capture and
the current journey's exclusive export port. It returns the exact associated
result SHA and checked checkout snapshot. It is not part of `runtime`, public
routes or model tools and grants no proof, publication or merge capability.
Its admission and lock order are in [native work correction](native-work-correction.md).

The managed Bot tool's bounded `work.checkpoint` action reaches the private
`checkpointNativeWork(sessionId, phase)` through the recorded Space's native work
inbox. The callback supplies exact caller/call identity; arguments supply phase
only. Host provenance, work-root scope and current correction admission remain
with their existing owners. Host-local tool submission refuses, and no public
checkpoint submission route exists. Checkpointing records private snapshots,
without publication or merge. Work inbox pulls and reconnect recovery join the
host lifecycle drain before transport shutdown.

Split chat composition selects `createSplitNativeWorkCorrectionBackend` with the
existing authenticated Agent upstream, `work.captureCurrent` and the bounded
Agent snapshot reader. Its one correction ledger omits ordinary export, so fresh
correction and retained version-1 records refuse without export or adoption;
sealed version-2 rounds retain exact adoption recovery. Missing split or Space
capabilities refuse without a local fallback.

Before ledger entry and again before checkpoint transfer, split composition uses
active captured-work admission. Local composition retains held local admission
followed by placement reuse outside its work lock. A settled split checkpoint
inbox reply repeats active capture admission, then delivers its retained receipt
without calling correction, evidence or export again. Runtime subscription wakes
and shutdown still use the existing work-inbox host pull/drain ports; this
composition adds no event subscription or stop handler.

The separate private `proveNativeWork(sessionId)` method reuses that correction
operation, native checkout owner and exact local work admission. That held admission
projects proof configuration from the same current private Bot definition read.
Split composition instead supplies `work.captureProofCurrent` and the existing
`splitCorrectionBackend`, sharing current captured work, configuration and
provider authority with its owning work admission. Neither branch performs a
second unlocked definition read.
It runs one configured regression/fix proof through the captured Space executor,
with no host execution path. Its exact return
contract is in [native work proof](native-work-proof.md). It is absent from
`runtime`, routes and model tools; checkpoint authoring uses the separate bounded
work-inbox action.

In separated mode the owner injects typed agent execution services into the same
coordinator. Secrets, Git, host sessions, knowledge and host proof stay on the
agent. Both placements keep owner queues; host queues send through bounded
execution operations. [Separated authority](separated-boundary.md) owns that
contract. Single-account installations retain local execution adapters.

`server/runtime.ts` distinguishes a space server with the existing `OPENCHAMBER_SPACE_IDLE_STOP_FILE` marker. That process constructs `createBotChildServer` only. Its persistent inbox and artifact capture use the authenticated tool context and existing UI-authenticated listener. It has no bot identities or coordinator. Host requests to the child inbox are explicitly refused before the OpenCode proxy.

| Runtime | Behavior |
|---|---|
| Web | Owns production Bot execution, authenticated routes and persistent state. |
| Electron | Uses the same in-process server and notification owner. |
| Hosted mobile | Uses its connected server's routes and existing event transport. |
| Capacitor mobile | Uses its connected server's routes and existing event transport. |
| VS Code | No Bot host or child composition is constructed. |

## Invariants

- Construction performs no provider reads or execution. The local bootstrap continuation starts workers after OpenCode readiness; the front door starts owner recovery through typed agent services. Neither delays the HTTP listener or initial shell. Mutation requests received earlier return `BOT_HOST_NOT_READY`.
- One watcher callback feeds host and space events. Item mutations, stage allocation and startup records populate the session index. Ordinary sessions and token deltas perform no Bot SDK or disk reads. Completed steps use the existing complete, cache-inclusive cumulative token reader. Discovery usage stays in its own ledger and contributes once to daily admission.
- An idle worker's usage is recorded before artifact collection. Failed collection
  becomes item attention through the session-event owner, retaining its checkout
  and producer for recovery rather than consuming the only completion event.
- Permission and form waits remain active stages. Their existing live attention entries resolve through ordinary replies. Authorization, budget and execution failures require explicit item attention.
- Isolated sessions resolve their recorded binding and current spaces host at each operation. Notices have separate host-owned persistence and a dispatcher-backed queue per session. Host session reads, queue transport and token readers are never substitutes for an isolated target.
- Local talkable work roots use local server composition, including captured
  Space placement. Captured split Space roots additionally support the bounded
  direct HTTP admission described above. The native
  HTTP guard calls their owner admission without consuming the request body;
  the existing proxy still owns transport. The control service receives
  `botsHost.admitControl`, and dispatch admission composes work scope with the
  unchanged legacy conversation owner. Dispatch-result wakes and automatic lead
  compaction call `botsHost.assertSessionInference` at their existing execution
  boundaries. Separated or isolated work never
  falls through into host creation. See *Talkable work roots* in
  `conversation-contract.md` for the missing transport seam.
- The child persists a tool call before merging `openchamber.botToolPending` into session metadata. Translation preserves the resulting metadata event. The host checks the recorded space/session before pulling the inbox. Recovery also pulls pending calls for recorded active fixing sessions. No host tool credential enters a space.
- Invalid tool inputs return `BOT_TOOL_INPUT_INVALID` with status 400 before item or effect writes. Strict action schemas remain enforced; the session can correct its input without explicit Resume. Operational failures retain durable attention and their original recovery rules.
- Production space options come exclusively from `readBotSpaceOptions(bot.space, selection)`. Each stage gets exactly its selected provider's explicit grant, the configured network and no setup commands. Missing grants produce attention. Host logins and other spaces' grants supply no implicit authority.
- `placement.js` persists an item's execution placement before session allocation. Stage creation, dispatch, stop, inspection, proof and notice routing use that placement. Changing the bot's isolation option affects new execution placements in either direction. Restart recovers older items from their isolated binding or first journaled stage snapshot, never from path spelling or current config. Conflicting captured history requires attention.
- Item detail and answer/resume/stop responses expose `sessionDirectories`, keyed by session ID. Active and archived inspection use captured placement independently of current bot configuration, including after its deletion. Host sessions use the captured host checkout. Isolated sessions require a matching stage and session in the retained host-owned binding. After space removal, `getSpaceArchive().sessionDirectory(spaceId, sessionId)` supplies the imported session's current host archive directory only for that exact retained pair. Missing archive records disable the link. These reads need no container startup or OpenCode read.
- Isolated inspection exports through code-out quarantine and adopts the promoted result before reading a correction. A remotely published head with the exact same immutable tree remains the candidate after signed publication. The private publication map translates proof SHAs only after comparing the corresponding immutable trees.
- Cleanup uses the recorded isolated binding and the spaces archival journey before removing the owned checkout. Failed or uncertain removal retains the record and worktree. A durable removal intent can reconcile an absent space after a lost receipt; a removed binding makes repeated stage Stop a no-op even while Spaces is disabled. Reconciliation repeats the locally verified, idempotent checkout removal before reading its final receipt, so a repaired dirty-checkout refusal can complete through a fresh host. Unknown user directories grant no cleanup authority.
- `stages.resume(capturedRunWithSessionId)` resolves the item's recorded placement and forwards the explicit Resume hook. It restores the same isolated container through the existing start/grant/read owners. It performs no prompt dispatch. The coordinator calls it only after checking Resume eligibility, budget and Stop state; ordinary dispatch and bootstrap remain fail-closed for interrupted bindings.
- Missing source identities produce durable, deduplicated attention items even before a stage session exists. Missing execution identities produce ordinary item attention through the coordinator. Push delivery remains the existing notification runtime's responsibility.
- Pending investigation returns HTTP 202. Scheduler acknowledgement retains the same occurrence without treating pending work as an authoritative empty result. Discovery completion reruns that occurrence.
- Existing PR-watch ticks wake coordinator reconciliation, including head/base/policy invalidation. A merged-watch settlement wakes closure; an unmerged close or failed watch produces attention. These callbacks do not await work that may drain the originating watch task.
- Shutdown stops scheduler admission and cancels the coordinator before awaiting host startup, then drains the remaining Bot owners and dedicated queues before closing Space and agent transports. Startup checks shutdown intent before coordinator activation and after recovery, and cannot activate provider/discovery owners after Stop. A failed cleanup owner does not prevent the remaining owners from stopping.

The public binding changes an external route behavior and consumes both existing
main record formats without changing their schemas. The private owner owns
identity, adoption and project admission; chat composition owns readiness and
public availability. Focused constructed-host HTTP tests cover this increment.
The parent owns the actual two-process runtime smoke and enablement review.

## Decisions

### Why public main routes delegate to the split owner

The private owner already owns allocation, retained adoption and exact agent
receipts. Delegating the existing route preserves those identity decisions and
avoids creating a second local main in separated execution.

### Why main prompts keep the native body owner

Ordinary composer selection, context and prompt calls already use native session
routes, so admission checks their private scope before the existing streaming
transport. Re-parsing them or routing them through an item queue would change
their body/lifecycle contract; body-dependent PATCH and batch controls need their
own existing-parser admission before they can join this path.

### Why page answers use private ownership at the unscoped route

The shared UI's answer request names only session and call IDs. Its originating
waiter already lives in the child. Reusing the existing answer-route parser and
current work admission routes that key to its captured child without another
wait owner or a UI directory convention. Unknown pages keep the agent route;
failure of known placement never authorizes that fallback.

### Why split results have their own admission and storage

The ordinary work inference gate deliberately refuses separated execution, while
the existing Space backend resolves transport without checking every current Bot
grant. A dedicated adapter adds fresh captured-source admission and keeps agent
mains receiver-only. Its private namespace prevents ordinary historical entries
from acquiring this authority during startup.

### Why separated selection keeps its raw result

Local stages decode the selected model at their existing selection boundary.
Separated stages return the selected config or defaults unchanged, including
`useDefaults`, explicit undefined values and omitted fields. The shared adapter
contract represents both results. Captures serialize that result as JSON;
neither host composition nor discovery inserts a model or rewrites the selector
output to satisfy a narrower local type.

Isolated creation and Resume consume only the selected provider when restoring
grants. Their decoded view preserves the remaining selection fields. Dispatch
decodes the complete model when execution consumes it. Host creation and outcome
reads do not acquire those requirements.

### Why composition has one server owner

The production adapters have dependency cycles around feedback, tool dispatch and provider targets. Late-bound closures resolve those owners after construction; the root entrypoint only supplies its existing capabilities.

Lifecycle owns readiness and shutdown flags. Composition callbacks read those
flags at call time; creating the owners does not start recovery or provider work.
Shutdown cancels the coordinator before joining startup, then drains observed
work and queues while the captured transports remain available. Each cleanup
failure is retained without preventing later cleanup owners from running.

### Why public mutation gates have explicit method signatures

The owner API derives each method's argument tuple from the coordinator contract.
Explicit wrappers preserve readiness checks and placement-enriched responses
without indexing a heterogeneous method table. The child composition imports
only its inbox and route owner, so it cannot construct owner execution services.

### Why isolated queues live on the host

The host must recheck current item, bot and session authority before inference dispatch. A dedicated queue retains that authority and durable IDs while sending through the recorded space's authenticated dispatcher.

`host-sessions.ts` types captured entries, placement, execution, token readers and
queue dependencies without changing queue paths or stored versions. Session reads
normalize raw and enveloped OpenCode responses; notice admission still validates
the automation marker. Queue events carry the global hub contract after checking
the captured session and space. Knowledge is collected on the host and written
through the current isolated owner. Shutdown waits for tracked host transfers
and settled queue writes before clearing the dedicated queues.

Native composer queues use `createBotWorkGoalQueues`, described in
[work-queue.md](work-queue.md), when local or trusted split composition receives its existing
optional trusted `workQueueHub`. Its retained queue supplies the existing HTTP
guard; the same owner supplies preparation, delivery receipts and generation-bound
ticks. Split composition replaces only the work owner's queue admission with
`work.splitQueueAdmission(split.withMainAdmission)`, preserving main-before-work
locking and the captured provider/Space transport. A supplied hub without a
trusted split owner cannot enable separated queues.
Startup and reconnect recover recorded Space root and auxiliary sessions
with current admission. Known per-session unavailability is logged without
blocking healthy recovery or legacy startup. Shutdown stops and drains those
queues and ticks before legacy session transports close. Agent reconnect recovers
the main owner before those goals; non-Space work remains excluded.

The same opt-in wraps the conversation guard with `work-goal-http.ts` before
Space forwarding. It projects individual native session and metadata reads,
Space-scoped session lists and the session-keyed objective alias. Existing
metadata Pause/Resume and native interrupt requests use the same lifecycle owner.
Direct Stop persists Pause before interruption, and native `resume=true` keeps
its existing query semantics and validates the captured current model. Known
ownership never falls through after refusal. Non-goal metadata keeps the child's
merge and conditional writers. Host goal changes publish the complete projected
metadata record so unrelated namespaces survive that event.

The opt-in exposes `workGoalProjection`, or null without the retained
queues. Its `projectSessionListGoal` port supplies the existing second argument
of `spacesHost.mergeSessionList`. Its `projectSessionMetadata` port supplies the
existing option of `spacesHost.startEvents`. Both use those same queues' durable
goal owner with fresh `definitionFor` and `listProjects` readers. Read projection
does not require execution readiness or refresh native permissions. An exact
retained association is checked before current Bot/project access. Confirmed
disabled, deleted or revoked access produces the existing revoked marker;
unreadable state and scope failures remain unavailable. Ordinary sessions and
work without a private goal keep their original metadata.

The trusted `workQueueHub` also supplies `injectEvent`. Host goal changes use
`goals.project(target, publish)` to inject one native `session.metadata.updated`
under the lifecycle lock, with the captured directory and Space ID. The complete
metadata record retains its siblings and puts `openchamberGoalProjection` beside
`data.metadata`. Accepted child metadata uses the same hub through the awaited
ingress port, with no second event subscription or custom metadata broadcast.
An execution-readiness failure leaves the durable goal valid and reports the
existing publication failure; it does not authorize child metadata or establish
revocation. Read-only ingress and later list repair can still project that goal.

Runtime mounts the optional list port at both the standalone OpenCode global
merge and the distinct front-door merge, resolving the current owner when the
merge runs. Each Space host start takes the optional metadata ingress port from
that owner. Runtime deliberately supplies no `workQueueHub` yet, so production
keeps both ports absent. Activation still requires the coordinating UI marker
reconciliation, trusted queue composition, combined compiler and final local app
proof. There is no product switch, internal preparation route, child goal
authority or default separated queue activation.

### Why goal metadata enters the native hub instead of control SSE

The shared control SSE consumer excludes `openchamber:session-metadata`, while
WebSocket clients also receive independent UI broadcasts. Adding it to both
channels would give goal updates two unordered paths. Native host updates and
projected child updates instead enter the existing hub once. Its WebSocket
bridge, replay suffix and global SSE proxy preserve the same order for these
captured Space events. Other host traffic keeps its existing SSE upstream.
SSE reconnect retains its existing authoritative list repair and subsequent
native events; it gains no replay promise. A missing WebSocket replay cursor
likewise keeps the existing reset and repair behavior.

### Why metadata wakes the child tool inbox

OpenCode already emits durable metadata events over the space's existing stream. The marker wakes an inward pull and carries no host credential or new listener.

### Why signed publication retains tree identity

GitHub signing rewrites commit IDs. Keeping the published head when its tree equals the exported correction avoids replacing verified publication with an older unsigned history. Proof runs the corresponding source snapshots inside the space and reports the verified published SHAs.

### Why placement belongs to the item

Bot settings can change while a stage is running. Keeping both host and isolated placement in an item-owned record prevents a later stage, Stop or notice from switching runtimes after that edit. The first captured stage snapshot supplies placement for older host executions that have no isolated binding.

### Why archive inspection keeps the execution journal

Retention moves the terminal item out of the active list while retaining its reports, diff and session addresses in their existing owners. The item read joins those retained records without recreating a checkout or requiring the bot definition; execution and mutation entrypoints still require an active item.

### Why cleanup reconciliation can finish local removal

The archival journey may remove the space before the checkout owner refuses a dirty directory or loses its receipt. Repeating that owner's verified idempotent remove finishes the captured cleanup after repair; a read-only check would leave a valid remaining checkout permanently unresolved.

## Validation

`host-work-goal-projection.test.js` uses the constructed opt-in host and real
durable work/goal owners to check the named ports before execution readiness,
current-access revocation versus transient reads, exact scope, independent
auxiliary goals, ordinary metadata and default-off queue refusal.
`host-work-goal-events.test.js` drives the real Space event reader, host Pause,
global hub, WebSocket bridge and loopback HTTP SSE proxy. A held lifecycle read
keeps a Pause behind accepted metadata; live WS frames, fallback SSE payloads
and cursor replay retain the same active/paused order and captured provenance.
An SSE reconnect receives unavailable then recovered projection without
converting the earlier confirmed revocation into readiness failure.
Only fixture-local records and synthetic loopback peers are written or used.
These checks do not mount runtime hooks or prove an installed app or relay device.

`split-main-http.test.js` mounts the actual authenticated conversation guard
before `createFrontDoor`, using real private ownership/Bot services and controlled
native HTTP peers. It checks byte-preserving native prompts, selection, context,
command, Stop and view; grant/root/archive/address failures; grant withdrawal
during the probe; prohibited controls; ordinary sessions with copied display
metadata; authentication; and public opening of the same main before a native
turn. These controlled peers acknowledge native requests without model inference.

`split-main-routes.test.js` exercises public creation, repeat opening, discovery,
concurrent retained adoption with history, current disabled/grant/registration
refusals, readiness, unmounted-owner refusal and authentication through the
constructed split host and real private authenticated bridge. No legacy items
are created. Discovery deliberately remains a durable mapping read during an
agent outage; it does not promise inference availability.

Main execution still installs the existing main permission profile and native
metadata-based main guidance. Bot mission parity is a separate gap:
`host.ts`'s `readSessionPurpose` resolves local `mainSessions`, which is null in
split composition, and the agent has no front-door main mapping. The discriminator
is a public-opened split main whose private mapping resolves but whose
`readSessionPurpose(sessionId)` returns null. In the actual agent knowledge store,
check `openchamber.bot-purpose` for that Bot's mission independently of the
metadata-derived main guidance. This binding does not add that purpose port.
The parent must resolve or explicitly account for this gap before enablement.
Title, archive and queue parity remain outside this main-opening increment.

`split-work-http.test.js` creates acknowledged work through the production host's
real mapping, inbox, placement and native creation owners, then sends a calculator
follow-up through owner UI authentication, the conversation guard, front door,
real Space dispatcher and authenticated controlled child peer. It checks exact
prompt bytes, retained placement and a refreshed read/edit profile; wrong or
missing address/placement, archived roots, lost grants, changed registration and
main authority refuse before forwarding. These are controlled server tests;
the parent owns actual app, container and packaged-runtime validation.

`split-work-pages.test.js` drives the unchanged UI answer function through the
authenticated front door and the existing native child answer registration.
Two acknowledged roots in separate captured Spaces have independent live page
owners; an identically keyed agent waiter proves that the answer reaches only
the originating child. Invalid, wrong-call, revoked, archived and unavailable
scopes retain the waiters. Decline, cancellation, owner authentication and
ordinary agent success/late-answer errors use their existing owners and result
shapes. Existing local work tests retain their page-answer coverage.
`split-work-pages.mutation.test.js` bypasses interception in a disposable front
door module. Exact-child settlement and revoked-scope refusal must then fail
against the independently waiting agent control. The production module is unchanged.

`host-split.test.js` constructs the production host with the existing authenticated
agent HTTP peer, real private mapping/work/placement owners and a dedicated real
collector. Controlled Space responses cover startup, control reconnect, one
authenticated metadata wake, wrong-context and unknown-session hints, unavailable
Space refusal without host execution or result registration,
result-event provenance, public main mapping reuse and shutdown with held
result and inbox reads. The collector refuses local transport and unknown
sources and installs no second subscription.
`split-results.test.js` covers normal and archived receiver delivery, one-turn
root results despite child metadata, refusal of unknown/agent-main sources,
missing native receivers and isolated durable restoration without importing
ordinary entries. `split-results-admission.test.js` changes grants, registered
paths, Space availability and native identity between source reads and withdraws
main permission during archive lookup. Refusals retain results without host
execution or synthetic writes.
The full two-process app, direct dispatch, complete parity and combined
compiler/build checks remain with the parent. The live baseline in
`/tmp/opencode/split-main-baseline-jXdBPH/run-zYd68e/requests.json` records healthy
authenticated owner-to-agent model access, `mainChat: false`, and 501
`BOT_MAIN_UNAVAILABLE`. The existing user runtime was not changed or probed.

`native-work-correction.host.test.js` calls the private host method against real
work/placement records, current registered projects and Bot definitions, native
checkout owners and the exclusive journey export. Disposable Git and a memory
place cover first adoption, current admission, scope refusals and reconstruction
of interrupted adoption with the exact retained candidate. No public tool,
provider operation or repository proof command runs.

`native-work-proof.host.test.js` invokes the private proof method against those
actual owners and a disposable calculator exec peer. It checks the current
configured arguments after export, the exact captured Space and candidate,
one proof execution, absence from the public runtime API, missing/read-only
work refusal and a definition change during proof. The peer executes the shared
bounded proof program locally and establishes no container-isolation guarantee.

`host.test.js` covers production construction, readiness refusal, config and managed rows, missing-identity attention, notifications, UI events, pending discovery, same-occurrence completion, discovery-inclusive budgets, token-event operation counts, suggestion conversion and the child inbox. `host-sessions.test.js` exercises actual isolated queue persistence and synthetic HTTP delivery with a controlled space owner and proves no host fallback on failure. `isolated-stages.test.js` covers the actual binding resolver and archival removal, including a disposable metadata-check mutation that must make the refusal assertion fail.

The lifecycle regressions in `host.test.js` drive budget interruption and public Resume through a fresh production host. Resume restores the captured space after the bot's isolation setting changes, creates a durable new stage attempt in that space and retains the original session. Separate cases recover Stop after a dirty-checkout refusal and after an actual binding receipt-write failure following successful space removal. Spaces uses controlled peers and checkout creation uses a controlled service context. The binding store, item/effect journals, stage adapter, production composition and checkout owner are real. These tests establish the coordinator's Resume callsite without live provider access.

`host-proof.test.js` runs the production composition with a real Git regression/fix pair and a SIGTERM-resistant host proof command, both after startup and during recovery of an enabled persisted item. Shutdown cancels the coordinator before awaiting startup, and startup guards prevent reactivation of the coordinator, provider or discovery owners. The host forwards cancellation into the process-tree runner, records inconclusive evidence and drains temporary proof checkouts while retaining the item's checkout. Service authentication uses controlled HTTP and a disposable locally generated app key. Removing only the host's signal forwarding makes the running-host regression fail; waiting for startup before cancellation makes the recovery regression fail.

`node packages/web/server/lib/bots/host-process.driver.mjs` starts real `server/index.js` host and child processes with temporary HOME/data and a controlled OpenCode HTTP peer. It exercises the real UI-auth gate, Bot config and admission routes, missing-identity item attention, notification-center route, SSE invalidation, child-only inbox, absence of child identities and graceful shutdown. It reads the canonical project ID from the real settings route.

These checks do not establish live model inference, GitHub/Jira/Discord writes, push delivery, Docker isolation, packed child tools, relay-device behavior or packaged Electron behavior. Those require the coordinator's authorized runtime QA.
