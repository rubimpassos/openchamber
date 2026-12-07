# OpenChamber sessions

## Ownership

This module owns server-side session creation, dispatch, forking, archive and metadata persistence, linked-item operations, task naming, and moves into worktrees. The control service consumes these operations. The UI owns its direct OpenCode fork repairs and linked-item display shapes; Git owns worktree creation, bootstrap, and removal. Server operations preserve the same selection, project-folder, archive-restore, and naming contracts as their UI counterparts.
Automation producers choose their metadata and permission policy.

`prompt-dispatch.ts` owns prompt expansion, Auto resolution, admission, goal
setup, selection application, knowledge synchronization and native delivery.
The service supplies its selection resolver and metadata writer, and resolves
the current admission hook at dispatch. Directory, creation, archive and
worktree policy remain in the service.

`archive-request.ts` owns the existing bounded ID and archive timestamp parser.
`archive-routes.ts` binds its parsed operations to the standard archive/unarchive
leaf routes, shared by ordinary registration and controlled split fixtures.
`agent-archive.ts` calls those exact Agent leaves over the existing authenticated
upstream and parses bounded replies. Every returned occurrence must belong to
the submitted batch, with the requested timestamp or null, and every submitted
occurrence must have an outcome. Unknown, missing or duplicate extra receipts
are failures, never successful archive admission.

`native-creation.ts` owns the admitted native create/callback/first-prompt
sequence. Both ordinary and placed local creation call it after the service
finishes directory, bootstrap and selection prerequisites and captures placement.
It calls the existing `createSession` and an injected prompt dispatcher. It
constructs no local session service, client, project path, routing or metadata
store. Its inputs and callbacks are private in-process owner dependencies.
The service still assembles the public creation result and session-created event;
the control action still registers result delivery.

`selection.ts` owns requested-selection validation and model/agent/variant
resolution for creation and dispatch. It receives a required directory-scoped
client factory and `readSettings({ directory, projectId })`; dispatch supplies its
already selected client explicitly. Local composition passes its existing client
factory and settings reader. `selection-defaults.ts` holds the existing catalog
matching and default/variant precedence; `selection-inputs.ts` still owns catalog
reads and readiness. None of these operations performs placement or registration.

## Invariants

- `create(payload, { metadata, permissions, onSessionCreated })` passes internal metadata
  directly to OpenCode's `session.create`, before the callback and first prompt.
  `payload.metadata` and nested client options are ignored. HTTP and agent
  adapters pass only the payload and cannot inject these internal options.
- Internal permissions are installed with creation, before the binding callback
  or any prompt. Operator-child question and secret denials are appended after
  that policy, so an owner cannot accidentally reopen them. Bot work scope
  uses this seam; its roots have no operator-child link and its auxiliaries
  keep the existing link and denials.
- The internal `allocation: { sessionId, beforeCreate }` option lets the owner
  persist a selected identity after directory/selection prerequisites and before
  native creation. Failure creates no session. The same ID reaches OpenCode;
  uncertain creation and a failed post-create callback retain private ownership.
  Payload fields cannot select an ID or either callback.
- Automation producers write `openchamber.automation` with `source`, their
  identifiers and `notify: 'finish' | 'attention'`. Identifiers include
  `projectId`, `suggestionId`, `lensId`, `runId`, `taskId`, `botId`, `itemId`
  and `stage` where applicable. Creation preserves the supplied JSON metadata.
- A failed creation does not run the callback or dispatch. A failed callback
  leaves the created session usable and reports its identity as partial success;
  no prompt is sent. Callers can retain that identity for recovery.
- The native core receives the admitted client/directory, resolved selection,
  allocation and initial prompt identity. Selection is not an authorization:
  the caller checks the requested selection and provider access before placement,
  and the dispatcher retains its selection and current admission checks before
  inference. Permission refresh must complete before selection writes or delivery.
  The core never retries creation, callbacks or an uncertain prompt.
- Prompt expansion is an explicit dispatcher dependency. Local composition uses
  `expandSnippets` unchanged; a different owner must supply expansion for the
  execution directory, without silently reading host project files. A stable
  initial message id retains the existing plain-prompt path even for slash text.
  Native creation preserves `ownWork` through `createSession`'s operator-child
  metadata, denials and pre-prompt note.
- Explicit forks clear `automation` and `kind: 'scheduled'`, preserve unrelated
  metadata and pause active goals. The shared UI twin,
  `packages/ui/src/lib/sessionForkInheritance.ts`, applies the same rules on
  web, Electron, VS Code, hosted mobile and Capacitor mobile.
- Re-linking a followed pull request without `followStack` preserves its followed
  stack. An explicit `followStack: null` removes that flag without changing the
  other refreshed fields.
- The OpenCode session record is authoritative for metadata and archive state after migration. A pending legacy entry overrides that record in reads and proxy responses until migration succeeds. Archive entries distinguish a timestamp, an explicit unarchive represented by `null`, and an absent entry represented by `undefined`.
- Archive-file mutations, persistence, and rollback form one serialized transaction. Serializing only disk writes lets an older rollback erase a later committed batch from memory and from the next snapshot. Temporary files share the destination directory so rename exposes a complete snapshot atomically.
- Archive writes remain disabled until the file is known. A missing file permits writes; a failed read preserves memory and permits a later retry. Loading merges into memory so changes made during loading survive. Malformed archive and metadata files are moved aside for recovery.
- Archive migration and user archive operations share a per-session queue. Migration reads the entry inside its turn so an older archive cannot overwrite a newer restore. Unknown sessions lose their legacy entries; failed pushes retain them for a later migration.
- Archive batches bound request work and return per-session partial results. Callers split larger sets into batches. `archiveState` preserves an unknown read result for callers that might wake a session; the display-oriented `archivedAt` falls back to active on read failure.
- Restoring an archived top-level session discovers archived descendants across every directory and uses OpenChamber lineage as well as OpenCode parentage. Moved parents can leave children in another worktree. Parents precede children, and repeated pagination cursors terminate the walk.
- A send reads the archived tree before restoring its root and yields to a newer archive or restore. Restore failure after prompt acceptance is logged without failing the accepted send.
- Metadata read, merge, decision, and write are serialized per session; unrelated sessions proceed independently. A failed authoritative read never becomes empty metadata and never permits a write over unseen fields. A session OpenCode does not know reads as empty metadata but cannot receive a metadata write.
- Conditional metadata writes, used only for context pins, go through the separate `metadata/compare-and-set` route, compare the expected record inside that queue, and return the current metadata on conflict. An older server cannot silently treat that route as an unconditional write. The queue is process-local and cannot serialize writers in another process.
- Legacy metadata loading must succeed before writes or migration. An unread file can hold newer state than OpenCode, and loading it after a write can overwrite newer state. Cancelling one reader cancels its wait and SDK read without cancelling the shared file load.
- Legacy metadata rewrites are serialized so an older snapshot cannot land last. Successfully migrated entries leave memory and the legacy file; an empty file is retained with a `.migrated` suffix for recovery. Failed pushes remain pending, except entries for unknown sessions.
- Failure to rewrite the legacy metadata file does not fail an already successful OpenCode write. The stale disk entry can be pushed again after restart until a later successful rewrite clears it.
- Metadata broadcasts contain the full merged record so clients that missed a patch can recover. Injected writers own persistence, broadcast, and goal-loop notification; local fallbacks perform persistence and broadcast without duplicating the injected writer's work.
- Linked-item requests contain operations against the record at write time. Accepting a client-computed `linked_issues` snapshot can erase a concurrent agent link even with serialized writes. Identity validation preserves unrelated metadata, untouched entries, and UI-owned extra fields such as author, avatar, guest payload, and thread.
- Stored link identity prefers the id even when the stored number is unusable. Older repository links can match by kind, number, and normalized address. UI re-link operations remove matching identities and append the refreshed entry; agent re-links preserve the original time, position, and fields the agent cannot know.
- Link URLs determine service and thread kind because an agent-supplied kind can be wrong. Native GitHub issue and pull entries exist only for github.com; discussions remain external entries that every UI can retain. Provider thread patterns canonicalize tab and query URLs so repeated links name one thread.
- Tracker matching follows registry order. A tracker that fails to load leaves its links usable as external entries. Unlinking accepts canonical thread URLs and case-insensitive identifiers; an ambiguous identifier removes nothing and requests a URL. `#N` identifies GitHub entries, while GitLab merge requests use `!N`.
- Explicit agent and model validation precedes session, worktree, and goal side effects. An empty catalogue is not authoritative absence and cannot reject an otherwise valid explicit choice. A new session's defaults require directory-scoped inputs to become ready within their deadline.
- Default selection re-reads a successful empty agent catalogue within a shared
  10-second model/agent/config deadline. Failed reads, plugin activation errors,
  and missing agents in a nonempty catalogue still fail without retrying dispatch.
- The selection owner has no default backend or settings source. Requested
  validation constructs a client only when a model, agent or variant is requested.
  Resolution retains one lazily read input snapshot per call, reads the stored
  session only when reuse needs it, and keeps variant-only lookup failures
  non-fatal. Extracting the owner adds no catalog requests or dispatch retries.
- `SessionSelectionError` identifies a dispatch selection failure before admission,
  goal setup, selection writes, or prompt delivery. The send service retains this
  private error type; transport errors after selection are never classified by
  their message or HTTP status as proof that a prompt was not sent.
- Catalogue id wins over upstream `modelID` regardless of catalogue order so a base reference cannot select a derived entry accidentally. Saved upstream names remain accepted. Hidden-model keys and selection objects use catalogue ids, including the selection object's `modelID` field.
- Selection precedence matches the composer. A named agent's model binding outranks defaults; an existing session retains its selection when dispatch supplies no replacement. Project defaults outrank global defaults, and a chat's Chats defaults take the project's place; legacy agent display names still resolve to agent ids.
- A nonempty catalogue skips configured models it no longer offers. An empty catalogue preserves configured models and saved variants. Hidden models are skipped for remembered and fallback picks, while explicit configured defaults stay valid; an all-hidden catalogue still supplies a fallback model.
- Variant resolution uses the agent pin and matching project or global model defaults before remembered effort and Default. An empty project or Chats level on the global model takes the remembered effort first, then the global level. A send that reuses an empty session's selection resolves the variant for the default model it picks; only a stored session selection keeps its own. Unsupported known variants are ignored, and a failed remembered-settings lookup cannot invalidate a valid model-only dispatch. Settings keep variant fields separate; OpenCode config uses its canonical parser and last-definition-wins precedence.
- Auto must resolve before either the goal or session selection reaches OpenCode because SDK dispatch bypasses proxy interception. An unavailable or unanswerable routing check skips a remembered Auto pick without refusing an otherwise valid request.
- Prompt delivery compares idle record ids so a remote clock skew cannot invalidate completion matching. No idle record is `null`; unreadable history is `undefined`. Prompt attribution retains the source session id even when its title cannot be read.
- Server-dispatched sessions receive standing project context here because no UI writes it. Context synchronization failure does not prevent dispatch. Fork repair precedes dispatch so a newly armed goal can replace the copied objective.
- Forks clear source-owned side-thread and review links and scheduled-run ownership. An active inherited goal is paused so the fork cannot pursue the source goal concurrently. File-backed objectives need a fork-specific copy, with inline text as the fallback; repair failures are logged because the fork already exists and remains usable.
- A child OpenCode creates itself (a subagent) gets a copy of its parent's metadata. When such a session appears with an OpenCode parent (not one linked only by metadata, as workflow agents and operator children are), every key of its `openchamber` namespace that still equals the parent's is removed, and a list such as linked issues or pins loses the parent's entries and keeps the child's own (`inheritedFromParentPatch`, run from the session-lead runtime's `session.created` handler). The lead mark always goes: a lead has no parent, and the parent may have rewritten its digest before the cleanup ran. A child created with metadata of its own keeps it, because its keys differ from the parent's.
- Forked context pins are mapped to copied messages using complete source and fork message reads. A temporary upstream 502, 503 or 504 gets one retry for the same page. Pin updates are decided inside the metadata queue so a concurrent pin is not overwritten. If the read still fails, inherited pins stay unchanged.
- Explicit Chats remain projectless even inside a checkout and resolve the Chats defaults. Other operations resolve the longest containing registered project within the same checkout, then the corresponding folder in the primary checkout, then the create-request lookup, then the directory itself. A registered path merely enclosing a linked checkout does not make that checkout its project. Checkout comparisons preserve project-path spelling because Git resolves symlinks.
- A worktree session starts in the corresponding project subfolder where OpenCode config lives. Git operations still use the checkout root. A missing folder, unavailable Git prefix, or unverifiable containment falls back to the root with a reported reason; an absent prefix never means a known root.
- New worktrees receive the registered project's merged setup through the bootstrap pipeline. Server-side setup resolution accounts for untrusted shared commands because no UI can ask for consent. Directories outside registered projects receive no setup. Contributor worktrees require the provider pipeline, whose head, fork, and remote cannot be contradicted by caller start refs or upstream choices.
- Session creation waits for checkout population and directory-scoped selection readiness. Git and setup have separate deadlines because dependency installation can exceed the Git deadline. Their combined wait stays below the request timeout; a setup deadline returns not-ready without dispatching work. A failed prompt after session creation keeps that session's folder.
- A move carries only explicitly named files because neither Git nor OpenCode's whole-worktree diff identifies which concurrent actor owns an edit. The session moves last. Stashes are applied by commit hash because concurrent pushes change stash indices; stash-list evidence detects whether changes were saved regardless of Git's output language.
- A setup timeout stops a move before stashing because ongoing setup could overwrite the only remaining copy of carried changes. The worktree and source session stay in place. Only an identical session, source checkout, and worktree input reuses that pending worktree, after verifying it still belongs to the repository; pending retries live only in memory.
- Move rollback removes only worktrees and branches created by that attempt. A retained retry target and pre-existing local branch survive. Removal requests cancellation of setup; carried changes return to the source, and a failed restoration leaves a stash named in the error. A failed stash-list read after stashing also reports how to locate the saved changes.
- Task names belong to worktree branch descriptions and never rename sessions. User-owned names win. Moving a session seeds the new worktree name from its current title, preserving explicit user ownership, because the new branch has no description and agents need not name the same task twice.
- Turn durations use OpenCode event timestamps and retain the first busy event through repeated busy steps. Only fully observed top-level turns are recorded, with subsession activity represented by the parent. Restart or event-stream reconnect discards starts because an end may have been missed; `endedAt` matches OpenCode's idle timestamp so readers can identify the turn.
- Archive rollback reads occupied entries and archived-tree traversal reads a nonempty parent queue. Their occupancy checks expose invariant failures without asserting away missing values.

## Decisions

### Why extract native creation after placement

The local service owns directory admission, checkout readiness and selection
planning. An owner that has already captured another backend cannot construct
that service without also supplying local routing and project-config owners.
The shared native sequence therefore receives its admitted client and trusted
callbacks directly. Extracting just this sequence keeps one creation and prompt
flow; moving planning into it would reintroduce the host dependency.

The extraction enables no split scopes, routes or UI. The local server path is
unchanged for web, Electron, VS Code, hosted mobile and Capacitor clients.

### Why selection validation and resolution remain separate

The routes validate explicit choices before side effects, then resolve defaults
after checkout readiness. Empty sessions require catalog confirmation of their
stored model and reject Auto; prompted sessions preserve explicit choices when a
catalog cannot establish absence. Combining the operations would change those
rules and repeat catalog reads. The owner exposes the existing two operations:

```ts
const selection = createSessionSelection({ clientFor, readSettings, isAutoReady });
await selection.validateRequestedSelection({
  directory, projectId, requestedModel, requestedAgent, requestedVariant, requireModelMatch,
});
await selection.selectForSession({
  client, directory, projectId, requestedModel, requestedAgent, requestedVariant,
});
```

The optional session id and `reuseSessionSelection` retain send/fork behavior.
Selection returns the same model, agent and variant values or existing errors.
Caller-owned directory admission, bootstrap, empty-session input checks, Auto
routing, placement admission and result registration stay in their owners.
`selection-inputs.test.js` also drives the extracted owner with the real SDK,
injected directory-bound catalogs and scoped settings, with host fetch unavailable.
The existing route and precondition tests retain the complete selection behavior,
including readiness deadlines, fallback choices and stored-session reuse.

### Why split integration still needs owner composition

The Bot main request consumer remains unmounted. Its injected `create` operation
still needs these dependencies before it can use the native core:

- An authenticated selection port around `createSessionSelection`, binding the
  registered project and execution directory to its scoped client and settings.
  The private owner now provides the existing precedence, catalog/variant checks
  and readiness behavior. The transport must parse and associate its request and
  response with that captured scope; current Bot provider/access checks remain
  caller-owned. Passing a chosen selection cannot bypass those checks or allow
  Auto where placed creation requires an approved concrete provider.
- Registered-project resolution and captured placement, including the execution
  client/directory and exact stable session/message ids. The local caller keeps
  its existing project lookup, bootstrap and placement operations.
- Allocation persistence and the post-create callback that verifies the identity
  and installs Bot purpose and Session Lead instructions. `onCreated` retains the
  caller's directory-lifecycle bookkeeping. These are trusted callbacks, never
  cross-boundary payloads.
- A dispatcher made with `createPromptDispatch`: selection, execution-side prompt
  expansion, current admission/permission refresh, and knowledge synchronization.
  Its goal/metadata and Auto owners are required only for operations that support
  them; the existing placed path continues to refuse goals and Auto.
- Result registration by the caller, after a confirmed dispatch, and collector
  backends for the captured work session and receiving main. The existing
  `dispatch-results` owner needs active status, session/message reads, archive
  state, synthetic delivery, trusted event provenance and the current `beforeWake`
  access check. It must retain the existing pending/not-scheduled result, parent
  association and `ownWork` follow behavior without a host backend fallback.

The independent [private split Space callback](../bots/split-work-create.md)
supplies this composition for a granted read-only Space project. It leaves the
consumer unmounted and refuses correction and non-Space execution.

`create-session.test.js` runs the core and real SDK/dispatcher against an injected
backend with no local project or session service. It covers allocation, callbacks,
permission refresh, initial prompt identity, attribution, lineage, missing
acknowledgement and partial failures. The existing Bot placed fixture exercises
the local caller, permissions at the first prompt and native result return to the
main and auxiliary parent. These are controlled application tests, with no live
provider or container-isolation claim.

### Why wait for an empty agent catalogue within selection

The first model read can finish before a cold worktree's agent registry is ready.
Selection waits for successful reads to become usable before applying the existing
default precedence. Retrying the whole send could duplicate a prompt or repeat
mutations, so only catalogue reads repeat, within the original selection deadline.

### Why metadata is an internal creation option

The automation owner supplies metadata and permissions before any prompt can run. Keeping them
outside the public payload prevents HTTP and agent callers from selecting an
internal automation policy through session creation. The shared creation helper
merges title and operator-child metadata over that input, retaining upstream
operator-child permissions and the pre-prompt note. The allocation callback
binds Bot work before native creation; `onSessionCreated` verifies the created
identity before dispatch, without making the display marker an authority input.

### Why explicit forks clear automation

A user fork starts independent work. Inheriting the source's automation would
keep its notification policy and automation identity on the user's session.
Both fork implementations remove the marker even when `kind` is absent.

### Why a server-side unread baseline and not marking all old turns unread

The server and VS Code extension share the data directory's `sessions-unread.json` baseline because earlier clients record no viewed watermark. Proxy responses treat turns ending by that baseline as viewed without writing OpenCode; an unreadable existing baseline stays unchanged because replacing it would silently mark newer turns seen. A save failure leaves the process using its in-memory baseline and permits another attempt on restart.

### Why require branch naming in the task-name call and not a prose reminder

An unpushed OpenChamber placeholder branch requires a branch name in the same call because agents can otherwise name the task and omit renaming the branch. User branches, pushed branches, and main-checkout branches remain untouched, and responses explicitly distinguish a kept branch from a successful rename.

### Why retain Linear's legacy kind and not store every tracker as tracker

Linear entries retain `kind: 'linear'` with the provider alongside it while the `/api/linear` alias supports older bundled clients. Those clients discard unknown kinds when writing their lists back, which would erase Linear links stored as `tracker`; readers accept both forms.

### Why measure turn durations on the server and not in the page

The unread duration remains visible after a page closes. The server's continuous event stream observes turns that no open page can measure, and stores their duration in session metadata.

### Why batch archive requests and not send one per session

Removing a busy worktree archives many sessions before removal. Bounded batches avoid the cumulative request latency of archiving each session separately while preserving individual failures.

### Why split mains use the parsed Agent leaf under their owner lock

The front door owns current Bot identity and grants, while the Agent owns native
archive state and legacy archive-file cleanup. Holding the exact current-main
lock through a singleton call to that existing leaf keeps those responsibilities
intact and serializes restore against replacement. A separate raw PATCH would
skip archive cleanup, and checking a batch before forwarding it would release
authority before the write. Ordinary contiguous targets retain their existing
batch operation; the shared 6-lane mapper bounds both forms.

### Why resolve fetch per call and not capture it when creating the client

Client fetch resolves `globalThis.fetch` at request time so runtime replacements and injected test implementations take effect for existing clients. Calls without a directory header can use OpenCode's default instance for session-id lookups.

### Why the local SDK contract accepts unchecked metadata and an absent signal

OpenCode 2.3.0 forwards `requestOptions?.signal` to fetch and serializes request
bodies with `JSON.stringify`. Its published types exclude explicit
`signal: undefined` and non-JSON metadata values that this module already passes.
`opencode-client-contract.d.ts` describes those inputs locally; the factory's
overload preserves the SDK implementation and every other client operation.
Tests exercise both inputs through the real SDK and record the fetch arguments.

Metadata uses the loose object's inferred type because its object guard does
not recursively validate values. A merge can retain a `Map`. Legacy JSON
container validation preserves the original parsed object, including session
ids such as `__proto__` that a parser's cloned output could omit. Recursive
merges narrow the previous field only after checking the incoming field, so
scalar replacements do not read inherited getters.

### Why archive batching shares a value iterator

The shared iterator yields each indexed value without asserting array
occupancy. It keeps the existing sparse-array calls, result indices and
concurrency limit. The archive predicate retains its number check for upstream
and injected values, including the previous acceptance of non-finite numbers.

### Why route inputs retain unchecked fields

HTTP bodies and merged settings expose optional unknown fields until the existing
checks narrow them. Optional-property predicates preserve primitive property
reads and inherited fields without claiming validated values. Null send and fork
bodies retain their property-access failure. Metadata and link schemas retain
their loose inferred values, including non-JSON fields.

Catalogue agent names and ids retain their string checks because catalogue
responses and injected clients can omit them. Array checks remain on catalogue
lists, variants, settings projects, hidden models and archive ids. Remembered
effort lookup retains inherited values so the existing enum parser rejects them.

`session-goal/create.js` declares its unchecked creation fields explicitly.
Its null budget default does not establish a null-only input or a validated
numeric return. Session routes validate the budget before calling it; the goal
helper still forwards unchecked input to its persistence callback.

### Why route occupancy checks preserve existing failures

Store construction requires a data directory only when an injected store is
absent. Reusing a session selection requires the existing session id. A null
routing result and a null agent list retain their property-access errors rather
than becoming successful empty selections. These checks expose impossible
internal states without casts or non-null assertions.

The SDK persists agent and model selection on sessions, so both switch calls
precede dispatch. Forks omit `before` when copying the whole session. Worktree
bootstrap opens OpenCode's checkout gate at `git-ready` while setup may continue.
Goal objectives use the typed prompt because command templates are unavailable;
their synthetic reminder follows the user prompt. A returned inbox item id is
required to confirm prompt delivery.

### Why stored unlink candidates keep their loose schema type

Stored unlink candidates use the inferred `storedLinkSchema` type, whose URL,
kind and number may be missing. The shared matcher accepts this partial identity
as well as HTTP entries and preserves unknown snapshot fields. Matching ids
require no URL. Number-based repository matching still throws a `TypeError`
when the candidate has no URL; the explicit undefined guard preserves the
previous property-access error and its message without promising a validated URL.

### Why preserve property guards for external values

File contents, event payloads and thrown values remain untrusted. Timestamp
guards retain the positive safe-integer rule. Property-presence guards box
primitives before checking inherited properties, preserving optional property
reads without claiming an unchecked record shape. OpenCode fork metadata keeps
its loose schema's inferred fields and checks goal objects before reading status.
Directory headers use the client's percent encoding for non-ASCII paths.
