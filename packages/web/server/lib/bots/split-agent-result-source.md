# Private split agent result source

## Ownership

`createSplitAgentResultSource(upstream, admission)` returns a private resolver for
an already acknowledged, non-Space Bot work root. It returns the existing
`DispatchSessionBackend` source contract. The split owner supplies it to the
dedicated Bot collector when its existing upstream has authenticated SDK fetch.

The required `withCurrent(sessionId, operation)` callback supplies the acknowledged
work binding, current enabled Bot, exact current main capture and uniquely
registered work project. It owns current-main admission, including the main's
registration, and holds current project and placement admission through the
operation. Missing or uncertain acknowledgements must supply no current state.
`isSpaceSession` is the owner's authoritative placement lookup, with no default.

## Invariants

The recorded `work.directory` is the canonical agent execution address.
`work.agent.projectDirectory` is the separately captured registered project path
and must still equal the current registration. The reader performs no owner-side
filesystem resolution. It pins the binding, project and main capture, rechecks
admission around each read, and rejects changed associations or Space ownership.

Transport is `createOpenCodeClient` using the existing `AgentUpstream.origin` and
authenticated `AgentUpstream.fetch`. SDK `session.get`, `session.active` and
`message.list` carry the percent-encoded canonical directory in
`x-opencode-directory`; the typed routes support this through SDK headers.
Authentication, response byte limits and existing transport deadlines stay with
`agent-upstream.ts`. The reader adds no deadline or retry policy.

Every source operation verifies the exact native ID, directory, absence of a
native parent, and Bot/work/project/main automation association. Session metadata
is removed before the collector can interpret operator-child presentation links.
The SDK active endpoint returns a global map; only the exact root's running entry
leaves this reader. Message reads request one descending page of 1 to 50 records,
reject oversized pages and discard pagination cursors. The collector owns message
record parsing. Read failures remain unavailable with status 503, including native
404/409 responses, and cannot falsely complete pending work as deleted.

## Decisions

### Why the source cannot deliver

Both receiver methods refuse. Synthetic delivery remains with the independently
admitted current-main receiver; a readable work root grants no sending authority.

### Why event provenance belongs to the parent

The backend ID is `agent:<authenticated upstream origin>`. `host-split.ts` accepts
it only for subscription context `{ origin: 'agent', spaceId: null }`; payload
labels supply no provenance. The reader opens no subscription. The remaining
runtime mount is the trusted native agent event watcher calling
`botsHost.processSplitPayload(payload, { origin: 'agent', spaceId: null })`.
The existing `runtime.ts` watcher currently forwards only Space events. Startup
and authenticated control reconnect already load and reconcile pending results.
`opencode/watcher.ts` currently passes only `spaceId` to `onPayload` and discards
the hub event's trusted `origin`. The parent must preserve that subscription
context, or use the existing authenticated agent subscription directly, before
adding the runtime forwarding call. A payload origin is never a substitute.

### Why registration does not resolve the source

The create callback already holds the per-Bot current-main owner lock.
Registration checks the acknowledged binding, current mapping, grants, unique
registry and readable main using owner reads that do not reacquire that lock,
then persists the collector entry. Only subsequent source resolution acquires
`mains.withCurrent`. The same creation receipt records `pending` or
`not-scheduled`; replay never creates another work session or registration.

The owner callback rechecks both registrations under the exact current-main lock,
and source reads use the owner's lifetime signal. The independent main receiver
admits the same non-Space binding and captured registered work path. Read failure
keeps the existing entry; registration failure reports `not-scheduled`. Ordinary
local and captured Space sources retain their existing collectors and transport.

`split-agent-result-source.test.ts` uses the real pinned SDK, real authenticated
agent fetch and UI password-session gate against an ephemeral loopback HTTP peer.
Only the peer's calculator session, active map and message pages are controlled.
It exercises no OpenCode process, provider, filesystem project, public split
route, queue or publication operation.
`split-agent-results.test.js` composes acknowledged native-work creation, that
reader, the real durable collector and the independent authenticated main receiver
against the existing controlled native peer. It covers calculator completion,
archived delivery, access loss, unknown prompt acknowledgement, trusted event
context and restart with a stable synthetic delivery ID. This is controlled
composition evidence; deployed OpenCode/provider proof belongs to the parent.
