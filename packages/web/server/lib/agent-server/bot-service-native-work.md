# Private native Bot work

## Ownership

`native-work-create` is an operation on the existing authenticated Bot service.
It accepts an exact main-create request and an owner-allocated
`{ kind: 'native-session', botId, sessionId }`, with the caller adapter's digest
of the admitted registered project ID and path. It creates only the initial native
work root. `createAgentBotNativeWork(upstream, admission)` is its private,
unmounted caller. The existing front-door gate refuses this namespace to clients.

The front door owns the current main, approved Bot definition, registered
projects, granted non-isolated work and allocated work binding. Its required
`BotNativeWorkAdmission.withCurrent(input, operation)` supplies those exact
trusted records and holds their admission through the call. It must require
unique current setup/work registrations and an unchanged project path, as well
as the existing durable main-create call receipt. `isSpaceSession` is the
authoritative owner placement lookup. Neither callback has a permissive default.

The agent owns only execution receipts, registered-project resolution,
directory-scoped selection and native delivery. It reuses
`createBotMainExecutionAccess.read`, `selectBotExecutionSession`,
`createNativeSession`, `createPromptDispatch`, `scanPermissions(false)` and the
execution-side snippet and knowledge owners. It constructs no item, Bot
coordinator, checkout, Space, queue or result collector.

`createAgentBotNativeWorkAdmission(upstream, admission).admit(target, options)`
is the separate private follow-up admission port. Its required
`BotNativeWorkFollowUpAdmission.withCurrent(sessionId, operation)` supplies
`{ bot, main, setupProject, project, work }` under current owner admission
through the authenticated `native-work-admit` RPC. It accepts only the existing
session ID and canonical directory as the target. It sends no prompt.

## Invariants

- Strict bounded schemas accept no path, permission, grant, metadata, raw action
  or native-parent override. The prompt has the existing 100,000-character
  main-create limit. The allocated work ID determines the initial message ID.
- Caller admission checks the exact current main and root binding, enabled Bot,
  setup/work grants and non-isolated policy before RPC. A recorded Space, known
  Space session or Space address refuses even if the Bot's current policy changed
  to non-isolated. No transport failure substitutes a host or Space target.
- The agent checks its ready main execution receipt, entire main capture, native
  main identity and archive state. It resolves both projects through the existing
  registered-project owner and verifies the work project's canonical registered
  ID. Selection reads only the work project, retaining application precedence
  and concrete catalog model/agent checks.
- The adapter computes `projectRegistration` from the trusted registered record,
  never from allocation payload fields. The agent compares its registered ID/path
  digest before effects and on every current check. A stale agent registration
  refuses before creation. Matching symlink registrations execute in the agent's
  canonical directory; the returned address grants no owner filesystem authority.
- A per-call lock and per-work lock protect one execution receipt. Reusing a
  call for another root, a root for another call, changed input or a changed
  registered directory refuses. Any pre-existing native session refuses,
  including one with matching display metadata. Only the exact SDK
  `SessionNotFoundError` allows initial creation.
- The receipt is committed before native create. Every later failure retains it.
  A receipt without a confirmed result refuses as `outcome-unknown` after repeat
  or restart; it never probes and adopts an uncertain allocation or sends again.
  A completed receipt replays its result without dispatch. Missing queued-message
  acknowledgement is retained as `promptDispatched: false`.
- Root metadata matches local host work and has no native parent or operator-child
  link. Creation and pre-dispatch refresh install the local host read-only scan
  profile plus bounded control, rendering and questions. Ambient shell, edits,
  raw subagents, web and MCP permissions remain denied.
- Native identity, current main and project registration are rechecked after
  creation, before selection writes and immediately before the first prompt.
  Execution-side knowledge must confirm success. Failed synchronization retains
  the session and stops dispatch. Slash text uses the plain prompt endpoint.
- The reply contains only the captured work/project address, concrete selection
  and prompt outcome. It schedules no result and grants no subsequent inference,
  correction, publication or front-door filesystem authority.
- Follow-up admission requires both an acknowledged owner `work.agent` binding
  and the agent's retained execution result with `promptDispatched: true`.
  Missing results and uncertain first-prompt outcomes refuse without adoption.
  The exact main capture, Bot, project, canonical directory and registration
  digest must match the receipt. The current setup registration has its own
  owner-derived digest, checked against the agent registry and main receipt.
- Follow-up uses creation's same `verify` and `current` checks and permission
  array. Those checks have two consumers: initial creation/dispatch and
  `native-work-admit`. Both verify the native root, association, lead timestamp,
  archive state, main capture and canonical registration. Admission only updates
  permissions with the read-only creation profile. It performs no creation,
  selection, knowledge mutation, metadata write or delivery.

## Decisions

### Why uncertain native work refuses replay

Native creation and prompt dispatch can succeed before their responses are lost.
A retained receipt prevents another create or prompt without inventing session
adoption authority. Completed receipts can replay their checked outcome.

### Why admission is a required private port

The agent has execution receipts, not current front-door Bot policy or work
placement. Passing trusted records under the existing owner's lock preserves
that authority without copying policy into an agent-side Bot store.

### Why follow-up admission is separate from creation replay

Creation replay returns a confirmed historical result without dispatch.
Follow-up must recheck current owner authority and the existing native session.
Its separate required callback cannot inherit authority from a creation request
or from readable result metadata.

## Parent integration

The private split owner's main-create callback now calls this port for
non-isolated work. `work-sessions` supplies current project admission and retains
the actual allocation before RPC; acknowledgement binds the canonical returned
directory and the separately captured registration path. It does not reacquire
the main lock held by the consumer. Public runtime composition remains closed.
Before public enablement, the parent must supply these typed owner integrations:

- The private split callback supplies `BotNativeWorkAdmission` from the current
  locked main-create receipt, allocated work and unique setup/work registrations.
  Its mandatory placement lookup rejects known Space IDs. Space creation keeps
  its captured backend and never falls back to this operation.
- A native work lookup/admission port backed by the retained exact execution
  receipt and front-door binding for later managed tools, HTTP inference,
  compaction, queue sends and wakes. Unknown or known Space targets must refuse;
  metadata cannot release the read-only policy.
- A knowledge purpose reader from the authoritative native Bot association.
  The existing execution knowledge runtime supplies work-lead guidance from
  native metadata; it must receive current Bot purpose through its existing
  `readBotPurpose(sessionId)` dependency before public use.
- A source `DispatchSessionBackend` with trusted event provenance and current
  wake admission, composed with the existing main result receiver, if automatic
  results are desired. The minimal creation reply is not a result registration.
  Legacy items and retained work require explicit admission; no compatibility
  fallback is introduced here.

The native lookup must retain the existing binding shape. Its initial typed
contract is `readNativeWork(sessionId: string): Promise<BotWorkSessionBinding | null>`;
only a matching execution receipt and authoritative owner binding may produce
that value. A separate required
`assertNativeWorkDispatch(input: Parameters<SessionDispatchAdmission>[0]): Promise<void>`
owns current permission refresh and refusal. Result integration uses
`DispatchSessionBackend` and the existing collector's `register` port; none of
these operations can be inferred from creation metadata.

The private permission-refresh portion is now implemented by
`createAgentBotNativeWorkAdmission`. Its production dependency is typed as
`BotNativeWorkFollowUpAdmission`, exported from
`bot-service-native-work-admission.ts`. `split-owner.ts` supplies it through
`withAgentWorkCurrent`, also used for result reads. That lookup reads
`work.read(sessionId)`, locates the matching `mains.readyCaptures()` entry,
then holds `mains.withCurrent(main, ...)` through the adapter's callback. Inside
that scope it rereads the acknowledged work binding and current Bot, and resolves
exactly one setup and work project from the current registry. It supplies
`setupProject` as well as `project`; paths come from that registry, never from
the follow-up target. Missing or uncertain owner bindings refuse.
`isSpaceSession` is required for both the work and main.

The host's authenticated conversation guard calls
`split.admitAgentWorkSession({ sessionId, directory })` for each supported
native composer action on an acknowledged agent work root. The saved binding
supplies its canonical directory; every supplied header or query directory
must match, and a Space address refuses. The adapter checks its effect-specific
Bot/grant/placement policy under the callback, performs the RPC, then re-enters
current owner admission and checks the same scope and policy before the guard
forwards the original unread body. A revocation during RPC refuses delivery;
the already restricted native profile remains valid.

The shared lookup supplies records only. Result reads retain their own admission
and confer no dispatch authority. The returned admission address is neither a
delivery token nor a lasting grant. `work-sessions`' legacy/queue/goal admission
and the Space branch remain unchanged. Public discovery and ensure remain
disabled; the parent owns combined checks and full live runtime validation.

## Validation

This change adds private module, process and receipt-format contracts.
Agent execution owns their parsing and persistence. The private caller owns
policy/placement admission. Controlled HTTP/OpenCode tests cover permission
parity against real local host creation, exact main and project scope,
authentication, repeat/concurrent calls, restart, partial outcomes and missing
acknowledgement. They use temporary data and no provider, account or Docker.

Run `bun run --cwd packages/web test server/lib/agent-server/bot-service-native-work.test.js --maxWorkers 1`.
The parent owns the combined compiler and runtime composition.

`bot-service-native-work-admission.test.js` uses the existing ordinary loopback
fixture with real private main allocation and work acknowledgement owners,
authenticated agent HTTP service, retained receipts and pinned SDK. It covers
restart, exact permission restoration, missing and uncertain receipts, replaced
mains/roots, archive, current grants, registrations and unrelated replies.
Run it with the creation suite using `--maxWorkers 1`. No provider is contacted.

`../bots/split-agent-work-http.test.js` drives the existing authenticated
front-door fixture and real host guard through native `/prompt`, with private
main/work creation and acknowledgement. It proves unread body forwarding,
current permission refresh, refusal without forwarding, revocation during RPC,
native selection/context/Stop, unknown ordinary sessions and disabled public
discovery/ensure.

| Runtime | Behavior |
|---|---|
| Web | Existing agent-work composer admitted; public discovery/ensure remain disabled. |
| Electron | Same server admission; no shell change. |
| Hosted mobile | Connected server's existing native composer admission. |
| Capacitor mobile | Connected server's existing native composer admission. |
| VS Code | No Bot backend. |
