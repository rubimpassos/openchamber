# Bot item conversation

## Ownership

The coordinator owns one durable root lead per item. `conversation` is separate
from the stage sessions. The registered project directory is its execution
address, including for items whose workers run in Spaces. Checkout disposal
never disposes the conversation. The existing coordinator remains the only owner
of workers, proof, judgment, questions, transitions and publication.

## Affected surfaces and risk

| Runtime | Behavior |
|---|---|
| Web | Authenticated server admission, normal native session transport. |
| Electron | Same server contracts and transport. |
| Hosted mobile | Same server contracts through its connection. |
| Capacitor | Same server contracts through direct or relay transport. |
| VS Code | No Bot backend; unsupported. |

Persistence risk belongs to the item store and conversation execution journal.
The optional field needs no conversion; old token records default conversation
usage to zero. Module and process contracts belong to the typed Bot services.
Native send admission belongs to the coordinator and transport guards. Focused
tests cover persistence, execution identity, restart, budget and refusal.
The parent runs combined builds, live runtime QA and review.

`session-defaults.ts` resolves the execution project's saved model, variant and
agent and reads the directory's OpenCode default only when the model is absent.
`conversation-queue.ts` installs owner admission before forwarding and joins the
native and conversation snapshots with independent revisions. Both keep runtime
owners deferred until the request is handled.

## Invariants

- A conversation has no parent and has the server-owned automation marker with
  `source: bot`, project, bot, item and `role: conversation`, plus `lead.at`.
- Session allocation uses a persisted identity before the SDK create. Uncertain
  allocation reconciles that identity; it never creates a replacement. Under the
  execution journal's owner lock, an `allocating` record first verifies the SDK
  session. Only a thrown `SessionNotFoundError` carrying that exact `sessionID`
  and a string message permits creation with the saved capture and ID. Existing
  sessions must pass the root, directory, automation scope and lead-time checks.
  Transport failures, other errors and malformed responses preserve the
  allocation for a later attempt without issuing create. A `ready` record whose
  session is missing fails; it does not recreate a previously established lead.
- Opening retained conversation information requires neither the bot definition
  nor its checkout. Sending still requires an active item and enabled bot.
- User chat reaches the item as feedback and does not Resume an interrupted item.
  Item detail exposes the coordinator question so the native chat can display
  it without a model turn. The answer route owns settlement, accepts only the
  matching question key, and deduplicates the user's submission by event ID.
  Provider replies and the existing explicit `item.answer` tool retain the same
  coordinator checks.
- The coordinator pass allocates a lead only for an active item that has none
  (legacy or uncertain allocation) and whose bot is enabled and not stopping.
  An item that already has its lead costs that pass nothing.
- An isolated Bot's lead gets read access only: no web and no MCP tools, because
  the lead runs on the host outside the Space gatekeeper.
- Pending-human gating never limits the lead. Token budgets do; a queued item
  that exhausts them stops its lead and stays queued like coordinator admission.
- Cumulative conversation usage is separate from stage usage and contributes once
  to total and daily accounting. Stop and budget interruption stop the lead too.
- Native payloads retain their messages, files and model configuration. The
  owner admits inference before the existing transport sends it.

## Main chat

Each bot has one main chat (`main-sessions.ts`): a durable root lead with
`automation: { source: 'bot', role: 'main', botId }`, in its own folder under
the managed Chats root, because a bot belongs to no project. Existing recorded
main chats keep their original folder and session ID. Its identity is
persisted before creation and verified like an item conversation. It may
ask questions, use lead controls, render pages and `openchamber_bot`, where
`bot.items` lists the bot's work, `bot.start` admits a manual item in a project
it may access (idempotent per operation ID) and `item.answer` relays an answer
to one of its items. The host posts a non-resuming notice to it on each change
of an item's state, wait or question. Its turns are not admitted by item budgets.

Main notices retain the legacy `bot-main` message ID namespace even though their
metadata carries the actual project and item addresses. Replacing that namespace
would repeat notices already accepted under the old IDs.

## Talkable work roots

`chat-sessions.ts` composes the existing main-session owner with
`work-sessions.ts`. The latter owns private session scope and admission only.
It has no item states, workflow runner, prompt queue, completion loop or result
delivery owner.

- From a verified main chat, `session.create` accepts a granted `projectId`,
  `prompt`, optional `title` and selection, and `returnResult: true` or its
  default. It rejects directory, worktree, pull-request, permissions, metadata,
  target and context overrides. It creates an ordinary root through the existing
  session service, with no native `parentID` or operator-child link. Several
  roots can start independently, including in different granted projects.
- Display metadata is exactly `openchamber.automation = { source: 'bot',
  role: 'work', botId, projectId, mainSessionId }`, alongside ordinary `lead.at`.
  Legacy `role: 'conversation'` is unchanged. Session snapshots, status, native
  messages and page requests remain the authoritative UI projections.
- Private records in `<dataDir>/bots/work-sessions/` bind session ID, directory,
  bot, project, original main session, creating session and work/auxiliary role.
  A placed record also binds the work root, registered host project path and
  Space ID. The session directory in that record is the Space address.
  They use the existing locked atomic adapter store. An internal allocation
  callback takes the work-session owner lock, rechecks current scope, then
  persists the binding and selected ID after creation prerequisites
  pass and before the native create. Failed binding creates no native session.
  Replaying an identical binding preserves it; another binding at that session
  ID refuses. The writer never holds this lock while allocating a Space or
  resolving a checkout.
  `onSessionCreated` verifies the returned identity and rechecks access before
  dispatch. Its failure returns the created identity as partial success, keeps
  private ownership and sends no prompt or result registration. A later metadata
  edit cannot release that ownership.
- The marker grants no authority. Control admission reads the private main/work
  records, checks the canonical session directory and parentage, current project
  registration, enabled bot and project access. Removing metadata does not
  release these checks; copying metadata creates no binding. Neither a caller
  context override nor another session's target can acquire Bot authority.
- The main chat can address its bot's recorded work. A work root can address
  itself and its direct auxiliaries. Lists contain only those recorded sessions;
  current grants and registered paths filter the bindings, and canonical
  snapshots must still name their captured directory. Revoked or moved work
  cannot hide eligible siblings. Project lists contain only granted projects,
  or the work's one project.
  In local server mode the main's admitted inventory includes captured Space
  work even when the Bot is isolated. Each placed listing callback rechecks
  project access and its capture, then reads only the bound session ID through
  the existing SDK. Unavailable reads appear in the control listing's additive
  `incomplete` field, preserving healthy siblings. This host-side admission does
  not implement the in-Space agent-local list action, which still needs its own
  bound callback in the child control composition.
  Work roots may delegate with the existing `session.create` and `ownWork: true`.
  Auxiliaries retain the operator-child link, question/secret denials and native
  result following. They cannot delegate again or ask for page answers.
- Host work roots and auxiliaries use the existing read-only scan profile,
  without web or MCP grants, plus bounded control and native render tools.
  Placed work with current `pr` or `merge` access also gets OpenCode's native
  edit tools inside the recorded Space. Roots allow questions and native
  `render.page` waits in their chat. Shell, raw subagents, workflows, schedules,
  placement changes, sharing and publication controls are not granted.
  Deferred page answers are refused because their
  independent wake transport has no Bot scope admission; use a live page wait
  in the work chat. Editing in a Space does not allow adoption or publication.
- Native inference POSTs, including compaction and experimental skills, pass the
  existing HTTP guard before the generic proxy.
  Session-service sends and queue dispatch pass the installed admission hook.
  All recheck the private scope and current grants and apply the restricted
  permission profile before inference. Failure sends nothing; it cannot reroute
  to another project or placement. User Stop and transcript reads retain their
  native paths.
- A control `session.send` to recorded placed work uses the existing
  `/api/openchamber/sessions/:sessionId/send` service inside that Space.
  Owner admission refreshes permissions before forwarding expected send fields
  with the captured directory. The target is never resolved or sent through
  host OpenCode. An explicit model must use the recorded provider and cannot
  be Auto; without an override, the session must still have a specific model
  from that provider. The child retains selection, goals, attribution and
  dispatch semantics. Its parsed reply must name the captured session,
  directory and provider, with a boolean dispatch outcome and a valid optional
  idle baseline. Host result registration uses that baseline unchanged.
  A failed or malformed reply is not retried and cannot register a result.
  UI queue transport remains separate from this control.
- A placed work root can archive its own auxiliary in the same captured Space.
  Both its private binding and the child's current `operator-child` parent
  relation must name that root. The standard archive action reads lineage from
  placed OpenCode, never the host. The owner rechecks the private binding,
  current access, placement and lineage before the existing child archive
  service writes. Its reply must account for exactly the requested ID;
  failures retain the ordinary archive error and are never replayed automatically.
  Repeating archive on an already archived auxiliary remains supported.
  The child service owns archive state and collector announcements.
- `returnResult` remains the control service's canonical
  `scheduleResultDelivery` path into `dispatch-results`. A root's dispatched turn
  reports to its calling main chat; auxiliary turns report to their creating
  work root. Root turns use one-answer delivery, while operator children use
  existing continued following. Registration failure retains the running session
  and returns the ordinary `resultDelivery: not-scheduled` reason. Delivery checks
  private work admission immediately before a resuming synthetic message. A
  revoked root receives no wake; the existing result entry remains pending until
  its authority returns. Archived targets retain non-resuming delivery.
- Automatic lead sleep compaction skips stable Bot work markers. The actual
  compaction request also checks private work admission, so removing only the
  automation marker cannot turn cache expiry into unadmitted inference.

### Why native sessions and a private binding instead of a new work coordinator

Session creation already supports internal policy and a callback before the
first prompt, and dispatch results already owns completion and delivery.
Persisting only scope keeps these owners intact and does not fabricate legacy
items. Existing item IDs, questions, artifacts, schedules and coordinator
recovery keep their prior contracts.

### Why placement and session identity are separate

The legacy isolated stage binding needs an item ID and a stage. New work uses
[its own Space capture](work-space-placement.md), reusing the existing journey
and native session service. The selected provider's approved grant is checked
against that capture, and auxiliaries reuse their work root's Space. Creation
uses the captured SDK transport and initial message identity. Result reads and
delivery resolve their two captured backends independently. A request for a
known live placed session with no matching Space address cannot reach host OpenCode.
No placement is inferred from display metadata, and no host fallback is allowed.
The main app answers a live page through the recorded Space after checking the
work's current scope. The child owns the wait and the original call still
receives the answer; the host does not add another page wait.

### Why archived transcript reads use the archive association

The private work binding keeps its original Space for retention and execution
admission. After the archival journey imports that exact Space/session pair,
the active archive owner's `sessionDirectory` supplies its retained native read
address. Only GET/HEAD of `/api/session/:id`, its `/message` list and an exact
`/message/:messageId` may pass without the original Space route. Every explicitly
supplied directory must equal that archive address. Reads retain their existing
retention tier, including after the Bot definition is removed; this grants no
execution admission. Missing associations and other paths keep the original
scope refusal, and the archive guard still owns its read-only restrictions.
The existing local native path or split front door forwards the admitted read;
the guard neither changes the backend nor takes an address from a request body.
If archival succeeds while Space deletion fails, the split front door still
refuses a session claimed by its Space index with `agent_session_refused`, even
at the exact archive address. This guard exception does not release that claim
or override the front door's identity boundary.

### Why Bot lists read private records instead of backend inventories

The private work membership already names every admitted session and its
backend. Reading those IDs preserves normal list filters across local and
placed work without granting a general Space query or starting unrelated
OpenCode locations. A failed scope stays explicit rather than becoming an
authoritative empty list.

Split mode has no owner-local main chat or control service. It retains
`BOT_MAIN_UNAVAILABLE` until the authenticated agent execution owner supplies
that path. Some placed chat operations still require a scoped control or queue
transport; they refuse rather than falling through to the host.

The supported server path is shared by web, Electron, hosted mobile and
Capacitor. VS Code remains unsupported. `work-sessions.test.js` exercises real
session/control owners and the SDK against a disposable loopback OpenCode peer:
parallel roots, pre-prompt binding, actual synthetic result delivery, page
answer routing, auxiliary scope, restart, grant revocation, placement refusal
and failed binding persistence. It does not establish live model inference,
container isolation or UI rendering.

## Parent integration

- `POST /api/projects/:projectId/bots/items/:itemId/conversation` returns
  `{ conversation: { sessionId, directory, createdAt } }`. Open that native session.
  Detail responses include its address in `sessionDirectories`.
- Detail returns `questionKey` and `questions` for the actual pending coordinator question.
  `/answer` accepts `{ text, eventId, questionKey }`; a missing key while a
  question is pending is refused. A stale key cannot settle the current question.
- The host installs admission into its existing session service and message
  queue. It registers `conversationGuard` before the local generic proxy.
  **The root server mounts `botsHost.conversationGuard` after owner
  authentication and before its front-door/Spaces dispatcher**, reading the
  current host through the same deferred slot as other owners. This is required
  because a separated request leaves before feature routes run. No body is read
  for unrelated sessions or reads. Matching native mutation bodies retain all
  fields. Matching native operations execute through the bounded typed
  `conversation-native` service and the existing SDK. They do not consume a
  request and then try to forward it through the streaming dispatcher.
  Session mutations through this guard refuse any active worker in the
  coordinator's stage index. Its transcript remains readable; Take over uses
  the coordinator and releases the worker before the normal session opens.
- The control service calls
  `assertBotLeadControl(metadata, action)` from `session-lead/bot-guidance.js`
  against the authenticated calling session before executing its action.
  This permits brief/digest and explicit read actions, and refuses worker,
  workflow, session-send and publication controls. The render owner retains its
  separate read-only worker and conversation-only answer/share policy.
  The same control slot calls
  `await botsServer.assertConversationControlTarget(action, resolvedSessionId)`
  for the resolved target, so an unrelated session cannot send to this lead
  through generic `session.send`. Native user chat remains the admitted path.
- Ordinary native sends keep using the current message/attachment/model
  transport. `x-openchamber-operation-id`, or the native message `id`, keeps
  admission identity across client retries. Queue sends use their persisted
  queue item ID. Session-service callers may supply `messageId`.
- Separated execution uses dedicated `conversation-*` operations. None uses a
  stage scope, checkout key or `hostSessions` fallback. Agent execution validates
  registration and its saved conversation capture at every operation.
- Per-session native queue routes are handled by the owner guard, even behind
  the front door. The host installs its native dispatch hook into that queue,
  preserving captured files and configuration through `conversation-native`.
  The root combines `await botsHost.conversationQueueSnapshot()` with its native
  queue read for Bot conversation rows. Native `{ revision, sessions }` keeps its
  revision, with the independent owner snapshot in `conversation`. Owner rows
  carry `queueOwner: 'bot-conversation'` in snapshots, mutation replies and events.
  The shared queue parser tracks these revision owners separately. Ordinary
  session queues retain their existing owner.
- No `lead.review` state, verdict or approval owner exists. Progress notices are
  non-resuming and have stable snapshot-derived event IDs.

`runtime.ts` is the actual bootstrap; `index.js` remains its facade. The control
service checks canonical caller metadata before each action and checks resolved
targets before dispatch. The tool adapter carries the authenticated caller
separately from an explicitly selected context session. Render capture always
uses its authenticated session, call and message.

Automatic idle sleep compaction excludes Bot conversation metadata when arming
and before dispatch. Cache expiry cannot start inference outside coordinator
admission. Ordinary leads and overflow compaction inside an admitted turn retain
their existing behavior.

## Decisions

### Why interrupted allocation reads before creating again

The process can stop after saving `allocating` but before OpenCode stores the
session. Creation can also succeed while its response is lost. The SDK's
session-specific missing error distinguishes these outcomes; a generic 404,
missing location or failed read cannot authorize creation. Preparation and the
`ready` write follow verification, so a failed create or preparation retains the
same capture for recovery without allocating a new identity.

### Why the conversation queue has its own revision

The agent's native queue and the owner's conversation queue write independently,
even for sessions in the same directory. Combining their counters would discard
valid updates from the owner with the smaller counter. Each snapshot and event
therefore retains its actual queue owner.

### Why a durable project root rather than a stage

Workers can change between rounds and their checkouts can disappear. A separate
root preserves the same conversation through these changes without granting the
lead worker or publication authority.

### Why an isolated Bot's lead has no network or MCP tools

Its workers reach the network through the Space gatekeeper. The lead runs on the
host and reads worker reports, so granting the Bot's web or MCP settings there
would let untrusted report text steer host network access past that gatekeeper.

OpenCode 2.3.2 presents allowed tools directly when `execute` is disabled. The
lead therefore calls the advertised `openchamber` tool for brief and digest
updates. Code Mode is unnecessary for those controls; their availability does
not require widening the lead's execution permissions.

### Why progress delivery is deduplicated in memory and by message identity

Every item change, token-only ones included, reaches the progress owner. The
snapshot excludes tokens and revisions, so its digest only changes with
authoritative state; the last delivered digest skips repeats without an
OpenCode call, and after restart the stable message ID turns a repeat into a 409.

### Why progress does not start another autonomous checkpoint

Authoritative state and proof reach the conversation as non-resuming notices.
The lead explains them when the user speaks. Existing coordinator controls
continue to decide what executes and publishes.
