# Private native Bot main execution

## Ownership

`allocateBotMainSession` separates the existing main identity allocation from
runtime creation. The front door must persist its returned allocation together
with the selected accessible `projectId` before calling execution. It remains
the sole owner of the Bot definition and current main mapping.

`createAgentBotMainSessions(upstream, { readCapture, resolveProject, readBot })`
returns `ensure(botId)`, `read(botId)`, `sync(botId)` and the migration-only
`adopt(botId, directoryDigest)`. Its readers belong to
the front door. Each call loads the private capture, checks Bot identity,
enabled state and access to the selected registered project, then uses the
existing authenticated Bot service transport. It never selects a project or
allocates an item. The unmounted
[front-door mapping owner](../bots/owner-main-sessions.md) supplies allocation
persistence and project selection. The parent supplies runtime composition.

The agent's `main-ensure`, `main-read`, `main-sync` and `main-adopt` operations live under
`BOT_SERVICE_ROUTE`. Normal agent API authentication precedes them; the front
door's existing gate refuses this entire namespace to UI clients.

The private `session-select` operation uses the same registry, authenticated
transport and codec. Its server-side adapter call is:

```ts
const call = createBotServiceCall(upstream);
const { projectId, selection } = await call('session-select', {
  projectId: registeredProjectId,
  model: { providerID: 'provider', modelID: 'catalog-or-upstream-model-id' },
  agent: 'build',
  variant: 'high',
}, { signal });
```

Only `projectId` is required. Choices are optional nonempty strings bounded to
256 characters; `model`, when present, requires both IDs. The reply is
`{ projectId, selection: { providerID, modelID, agent, variant? } }`.
The agent resolves one project ID through its existing project readers, verifies
the canonical directory and matching ID against registered settings, and reads
only that directory's catalog and settings snapshot. Requested and resolved
choices use `createSessionSelection`; model matching is required, including when
the catalog is empty or unavailable. The returned agent must also be present in
an available agent catalog. Catalog model IDs replace accepted upstream aliases.
Project/global/OpenCode defaults and named-agent precedence remain the shared
policy. Auto is unavailable, including configured defaults and replies.
The codec checks the returned project ID and the usual request association.

This operation accepts no directory, session identity, metadata, permissions,
prompt or placement. It writes no project files and creates no sessions.
The eventual private front-door caller owns current Bot grants and provider
admission; the placement owner must admit the concrete provider before execution.

The additional unmounted `main-create-pending` and `main-create-settle`
operations carry the [private main-create inbox](../bots/main-create-inbox.md).
The agent execution service shares one inbox with its local trusted tool
callback. Standalone handlers without that injection refuse. Neither operation
accepts request submission or a work-execution command; public split-main chats
remain disabled.

`main-result-deliver` accepts only the capture and the bounded
`DispatchSyntheticMessage`. It verifies a ready execution receipt and the native
main before calling the native synthetic endpoint in the receipt's directory.
`createAgentBotMainResultReceiver` supplies the owner-side receiver port. Its
required captured request pins one exact main, and its private readers recheck
the current mapping, enabled Bot and project grant on every archive read and send.
The required `hasSourceWork({ main, sourceSessionId })` must consult authoritative
owner work associations and return literal `true` for that exact source and main.
Metadata supplies the candidate source ID, never the association's authority.
The adapter repeats mapping and grant admission after that lookup before sending.

## Invariants

- Inputs contain only project ID and the captured Bot ID, session ID, lead time,
  selection and title. Strict, bounded schemas refuse arbitrary paths, metadata,
  permissions, item IDs and generic commands.
- `main-ensure`, `main-adopt` and `main-sync` also require a separate current
  `purpose: { name, mission }`, parsed with the existing Bot definition bounds.
  The front door reads it after current capture, enabled Bot and registered
  project-grant admission. Purpose never enters the immutable request, allocation,
  receipt comparison or installer migration digest, and grants no authority.
- The Agent writes purpose through the ordinary session knowledge writer with a
  typed per-call override at the verified receipt's exact session and directory.
  Its optional receipt `purpose` preserves older saved receipts. An ordinary
  later knowledge sync projects it only from a ready receipt whose registry,
  native root, archive state and exact directory still verify. A non-ready or
  mismatched receipt fails that read and preserves existing instruction entries.
  Native display metadata supplies no configured purpose.
- Ready-purpose changes persist before joining the knowledge writer's per-session
  queue, so an ordinary sync queued behind the override sees the current value.
  Failed receipt writes preserve previous bytes and prevent synchronization;
  failed knowledge writes retain the descriptive purpose for an identical retry.
  Creation and adoption still acknowledge readiness only after knowledge succeeds.
- The agent resolves the selected project against its registry and reuses its
  registered-project checker. It derives the private chat directory and fixed
  permissions through `MainSessions`, independently of project paths.
- Agent receipts are keyed by session ID and bind the entire capture and
  registered project path. They are execution receipts, never a current-main
  index or Bot definition store. Changing a captured field or moving the
  registered project refuses that receipt.
- An `allocating` receipt is written before native creation. Only the SDK's
  session-specific missing error for the exact captured ID permits creation.
  A transport error or malformed response cannot authorize it. A lost create or
  sync response retries the same identity.
- A ready receipt verifies the native root, directory, main role, Bot ID and
  lead time. Missing ready sessions fail; archived sessions can be read but
  cannot be ensured or synchronized. Only the front door may allocate a
  replacement.
- Permissions and knowledge synchronization must succeed before a ready write.
  A false knowledge result is failure. Partial execution keeps its allocation
  for retry; neither side rolls back a successfully created native session.
- Replies use the existing bounded association envelope and check the captured
  session ID and lead time. Returned directories describe agent execution;
  they grant no front-door filesystem or control authority.
- Same-address `main-adopt` additionally accepts a 64-character lowercase hexadecimal
  `directoryDigest`. It matches the digest against the configured agent Chats
  and legacy agent-data `bots/home` derivations before any native read. The
  operation never creates a session, changes a model or consumes transcript
  input. Only an existing verified, unarchived root can receive ordinary fixed
  permissions and knowledge synchronization and then a ready execution receipt.
  The reply must match the captured ID, lead time and directory digest.
- An existing same-address adoption receipt must already be ready and bind the entire request,
  current registered project path and exact derived session directory. A different
  or allocating receipt is preserved and refused. Ordinary `main-ensure`
  allocating recovery and pre-pinning receipt placement remain unchanged.
  Missing native history reports `BOT_MAIN_RETAINED_SESSION_MISSING`;
  unsupported placement reports `BOT_MAIN_RETAINED_DIRECTORY_UNSUPPORTED`.
  Failed verification or synchronization writes no adoption receipt. A lost
  acknowledgement may leave a ready receipt for the identical retry.
- Relocating `main-adopt` additionally accepts the bounded, Node-only installer
  association from `bots/main-migrations`. It binds the complete ready capture,
  original directory digest, expected destination and verified copy digests.
  The agent compares that destination to its own derived Chats address and
  reads only through that safe SDK context. Source identity comes from the
  exact capture; paths from child events or metadata grant nothing.
- Relocation requires the authoritative `isSessionArchived` dependency and
  checks native and application archival before move and ready commit.
  Registered project identity is rechecked before both effects. A source
  directory that still stats successfully refuses before receipt or move;
  only exact-source ENOENT/EACCES permits using supported native `session.move`.
  Ordinary SDK fetch trust remains active.
- A `relocating` receipt pins the association before native move and cannot
  enter normal ensure's absent-session creation path. Ready/mismatched or
  allocating receipts from another flow cannot be overwritten. An identical
  relocating or ready receipt can finish from its exact native destination
  without another move. An unrelated destination or an already-moved root
  without a matching receipt refuses.
- Dispatch results preserve the original ID, text, description, source session ID,
  outcome metadata and `delivery: 'steer'`. Archive reads include native and
  agent-owned archive state; delivery rechecks both and forces `resume: false`
  when archived, while retaining an explicit non-resuming request. Only the SDK's
  declared `ConflictError` from the exact native synthetic call acknowledges the
  existing message ID; the SDK does not retain that response's HTTP 409 status.
  Other failures propagate. The owner receiver wraps delivery failures as 503:
  the dispatch loop would otherwise settle owner/receipt conflicts as native
  409 acknowledgements or discard an unavailable receiver on 404. The original
  failure remains the error's cause and the saved message ID remains retryable.

## Decisions

### Why current purpose is separate from the captured request

Name and mission can change while a Bot keeps its main session. Capturing them
in allocation or migration identity would refuse that valid update. A typed
writer override supplies initial creation and adoption; the verified Agent
receipt projection keeps ordinary sync from clearing the assigned entry.

### Why session selection uses the application policy

The agent already owns the registered project, directory-scoped OpenCode client
and application settings. Reusing `createSessionSelection` preserves normal model,
agent and variant precedence without running inference or introducing a second
Bot defaults policy. This private operation additionally requires catalog evidence
for the concrete model and agent because its result will precede placement.
Legacy `defaults` and captured main-session execution keep their existing paths.

### Why an execution receipt instead of another main owner

Calling the local main owner on the agent would let it allocate replacements
and persist a competing current-main mapping. Sharing its execution mechanics
and identity allocator preserves the local format and behavior while keeping
replacement authority with the front door.

### Why retained adoption has a separate operation

Normal ensure can create an absent allocated session. Retained adoption must
preserve the original history, so absence is a blocker and can never reach
that branch. The front door converts the legacy mapping only after this
operation's verified receipt, under its existing owner lock.

### Why public split-main chats remain unavailable

Agent execution now composes its shared create inbox and trusted managed-tool
callback. `chat-sessions.ts` still returns `BOT_MAIN_UNAVAILABLE` in split mode.
The front door's effect receipt, work admission and placement, user prompts,
queue, page/result routing and release require their own integration proof.

### Why the result adapter exposes a receiver port

`BotMainResultReceiver` is only the `isSessionArchived` and `sendSynthetic`
portion of `DispatchSessionBackend`. A complete backend would also authorize
source session, message and activity reads and establish event provenance, which
this increment does not own. Later composition can combine this typed port with
those independently authorized operations. No source read, creation, generic
prompt transport or front-door dispatch loop is added or mounted here.

## Validation and risks

The local-main change is a module contract change. Its existing focused suite
covers retained mappings, replacement and notice behavior. The new internal
HTTP and receipt formats are process and persistence contracts owned by agent
execution. Controlled local peers cover regular authentication, one creation,
repeat and restart, knowledge failure recovery and association refusals.
Existing Bot service tests cover the shared transport extracted without changing
its contract. The parent owns the server compiler and combined integration.
The owner retention suite described in
[the mapping contract](../bots/owner-main-sessions.md) proves both retained
placements and acknowledgement recovery using controlled loopback peers.
Installer-associated relocation uses normal native move after that exact copy;
it performs no database transform or transcript import. The controlled relocation
suite preserves all original messages and exercises interrupted replies and
knowledge synchronization through the same service boundary.
Production split remains closed pending parent mounting and combined proof.

`bot-service-main-result.test.js` drives authenticated service calls against a
controlled native HTTP peer. It covers stable-ID delivery and acknowledgement
after a lost response, archived and explicit non-resuming delivery, archival
between lookup and send, changed mappings, revoked grants, source associations,
receipt/native identity failures, bounded inputs and unrelated replies. Removing
the owner source-association check makes its refusal case deliver successfully
and fail the test; restoring the check reinstates refusal before the write.

Run from the repository root:

```sh
bun run --cwd packages/web test server/lib/agent-server/bot-service-selection.test.js server/lib/openchamber-sessions/selection-inputs.test.js --maxWorkers 1
bun run --cwd packages/web test server/lib/agent-server/bot-service-main.test.js server/lib/bots/main-sessions.test.js server/lib/agent-server/bot-services.test.js --maxWorkers 1
bun run --cwd packages/web test server/lib/agent-server/bot-service-main-result.test.js --maxWorkers 1
```

Web, Electron, hosted mobile and Capacitor retain the unavailable split-main
behavior. VS Code has no Bot backend. No UI, account permissions, model turn,
container isolation or packaged-runtime behavior is established by these tests.
