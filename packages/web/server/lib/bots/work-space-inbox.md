# Native Bot work Space inbox

## Ownership

`work-space-inbox.ts` provides a private transport for a work root's native
`session.create` auxiliary request, bounded `work.checkpoint` request and
bounded `work.artifact-origin` admission request.
`host-child.ts` mounts it and emits a wake
hint; `work-sessions.ts` owns admission and receipts on the host.
`isolated-tools.ts` owns the shared durable request/wait/settlement mechanics;
legacy tool catalogs, records, routes and exports retain their existing shape.
The shared managed Bot catalog adds `work.checkpoint`; the legacy item inbox
explicitly excludes that action. `work.artifact-origin` is not a model-callable
tool: the managed sender alone posts its own exact session, call and message
identity through the child server's tool dispatch, and the host admits it
through the real `createNativeArtifactOriginAuthority` for its recorded root.

For a recorded split Space root, `host-split.ts` supplies the private native
creation consumer already shared with initial Space creation. `host.ts` selects
it in the existing pull/recovery methods, leaving the local callback in place
for local work. Split admission verifies the captured current main and work
root before reading this inbox. No public discovery or ensure is enabled.
The dedicated collector admits the recorded auxiliary and its separate captured
work-root receiver, so confirmed creation registers pending delivery. Existing
receipts retain their exact result on replay. The source, receiver, follow and
current wake contracts are documented in [split-work-create.md](split-work-create.md).

Trusted child composition constructs `createBotWorkSpaceInbox({ dataDir,
onPending })`. A local tool calls `request({ sessionId, callId, parameters },
{ signal })`. `parameters` accepts prompt, optional action `session.create`,
title, model, agent and variant, required `ownWork: true` and optional
`returnResult: true`. No normalization or defaults rewrite captured parameters.
Project IDs, directories, addresses and unknown fields are refused. The owner
derives project and placement from its private binding.

The existing managed Bot callback supplies its trusted session ID and call ID.
For `work.checkpoint`, its only model parameter is `phase: regression | fix`.
The child converts that call to inbox `parameters: { action: 'work.checkpoint',
phase }`. Its work marker is an early routing check, never host authority.
The host invokes the already composed `checkpointNativeWork` through its work
owner. The catalog explains sealing tests-only regression before implementation,
then fix with those tests unchanged. These private snapshots grant no shell,
test execution, adoption, publication or merge.

Separated work reaches this request through the direct managed
`openchamber_checkpoint` tool. Its only model input is `phase`; the generated
callback supplies session and call identity. `work-checkpoint-permissions.ts`
owns the tool-profile admission shared by initial allocation and resumed
dispatch. It requires the trusted composition's current checkpoint availability,
the exact native work root, current isolated Bot correction access, current main
and a verified ready captured Space. Initial allocation updates the same
permissions array already captured by native session creation before that
session is created. Missing support grants nothing. General Bot tool permissions
remain unchanged locally and stay denied for separated work.

Trusted composition mounts `registerBotWorkSpaceInboxRoutes(app, { inbox,
isInsideSpace })` after the child API auth gate, before the generic proxy.
The routes are `GET /api/openchamber/bots/work-space-inbox?sessionId=...` and
`POST /api/openchamber/bots/work-space-inbox/settle`. The host dispatcher refuses
client forwarding of this namespace. The owner uses its internal transport.

The owner constructs `createBotWorkSpaceInboxTransport({ fetchImpl })` with
the transport captured from its recorded Space binding. `http://space.invalid`
is a transport-only origin, matching the existing Space SDK adapter. Neither a
request nor event metadata can select its destination. `pending(sessionId,
signal?)` parses the complete page before returning typed entries. `settle({
id, request, reply }, signal?)` requires the exact request and an explicit
`{ settled: true }` acknowledgement. Replies use the existing inbox JSON
success or sanitized `{ code, status, state }` failure envelope.

Web, Electron, hosted mobile and Capacitor use the same server contract.
VS Code has no Bot/Space backend.

## Invariants

- Identity is the canonical digest of exact `{ sessionId, callId }`, as in the
  legacy inbox. Work records live separately under `<dataDir>/bots/work-space-inbox`.
  Reusing an identity with changed parameters or changed settlement is refused.
- Pending persists before `onPending` runs. A failed wake or aborted waiter
  leaves the durable request recoverable. Retrying the same call can wake again.
  No timer polls and no record is evicted.
- The atomic store and per-call owner lock preserve the previous complete
  record on failed writes. A lost settlement acknowledgement can be replayed.
  A restarted child replays settled success or refusal without executing work.
  In-process waiters belong to their constructing inbox instance.
- Pull returns up to 100 pending calls for exactly one session. Settling those
  calls exposes any remaining pending calls on the next pull. Invalid pages,
  duplicate identities, wrong-session calls, failed reads and malformed
  acknowledgements are failures, never authoritative empty pages.
- Space data and metadata remain untrusted hints. Before executing anything,
  the caller must match its private Space/session/root binding, role,
  canonical directory, current Bot/project grants and Space event provenance.
  Only a work root may delegate; an auxiliary cannot delegate again.
  An absent root, auxiliary, wrong root capture or wrong event Space refuses
  before reading the child inbox. Checkpoints additionally require current
  correction admission through the existing checkpoint owner.
- Pulling is repeatable and grants no execution authority. The host persists
  its receipt before native creation; on reconnect it repeats settlement, not
  creation. An unconfirmed creation is reported as such.
- Existing delegation requests and retained receipts keep their original format.
  A checkpoint shares per-call receipt capture and immutable settlement. A lost
  settlement replays the retained reply. An interrupted checkpoint dispatch can
  re-enter only the existing checkpoint ledger, which returns the sealed result
  or refuses an uncertain snapshot. It cannot author a replacement.
- An artifact-origin settlement carries the exact admitted origin identity
  without the render body: binding, origin metadata and the checked input
  digest, parsed through `nativeArtifactAdmissionReceiptSchema`. The render
  body can reach 200,000 characters, so a full-body receipt can exceed the
  1 MiB settlement envelope and wedge a durable receipt as undeliverable;
  metadata keeps every receipt far below it. Replaying a settled admission
  re-enters the same authority, which returns the retained record unchanged
  or refuses changed current admission before the replay is delivered.
- Host pulls and reconnect recovery are lifecycle-observed. Stop refuses new
  admission and drains active receipts and settlement transport before returning.

## Decisions

### Why one durable owner with separate schemas and storage

The existing isolated-tool inbox already owns atomic capture, waiters, abort
cleanup and immutable settlement. Parameterizing its schema and storage keeps
legacy behavior intact and gives native work a separate protocol without
duplicating that lifecycle or admitting legacy service actions.

### Why checkpointing shares the work inbox

The recorded Space event, exact managed call identity and durable settlement
already have one owner here. A typed phase request reuses those guarantees while
the existing checkpoint owner retains all snapshot and correction admission.
A public submission route or a legacy item call would introduce another
authority path.

### Why separated work gets a checkpoint-only tool

The general Bot tool contains publication and messaging actions and has no
per-action permission gate. Its child fallback also accepts those actions into
the legacy inbox. A separate strict phase tool grants the approved checkpoint
request without exposing that catalog; the existing host checkpoint owner still
checks every request and retained replay.

### Why trusted captured transport instead of request-selected scope

The private owner binding identifies the Space and project. A caller-provided
project or address cannot establish that authority. The transport validates
shape and stable identity; the parent owns authorization and native execution.

### Why the artifact-origin receipt carries metadata only

The admission receipt is `nativeArtifactInput` without the body: the exact
binding, origin, requirement and input digest the host authority retained. The
render body is bounded at 200,000 characters but the settlement envelope is
1 MiB, so a body-bearing receipt could be produced and then never deliverable.
A capture beside the renderer rebuilds the body from its own render input and
checks it against the receipt's input digest, so the digest is the exact
witness the child needs. Execution capture bytes stay with the child until the
host separately collects and validates them.

`host-child.ts` supplies this request port to `native-artifacts-child.ts`, which
parses the exact receipt for managed `render.page` capture. It forwards cancellation
to the existing inbox waiter. A plain page creates no origin request and keeps its
own answer wait. Child shutdown aborts pending capture admission and drains writes;
it does not replace the renderer's page owner.

`work-space-inbox.test.js` exercises disk-backed restart and replay, exact-call
refusal, abort recovery, legacy separation and real loopback HTTP pull/settle.
These controlled checks establish storage and transport behavior only; they
make no container isolation or live inference claim.

`native-work-checkpoints.tool.test.js` drives the managed callback, child inbox
and real composed checkpoint owner against disposable calculator files and the
existing local Space exec peer. It covers both phases, retained replies,
ordinary authorization refusals and host shutdown during settlement. The parent
owns the combined compiler and managed Docker proof.

`native-work-checkpoints.managed.test.js` loads the generated plugin, runs its
agent and tool registration callbacks, and delivers both phases through the
authenticated HTTP callback, child inbox and split ledger for `pr` and `merge`.
`native-work-checkpoints.permissions.test.js` covers withheld initial and resumed
profiles, lost current admission and auxiliary refusal.
`native-work-checkpoints.managed.mutation.test.js` removes availability checks
and strict input preservation separately in disposable owners. The ordinary
refusal assertions must fail there and pass with the production owners.
Permission visibility uses a controlled peer for the documented rule precedence;
these runs establish no real OpenCode generation or container-isolation claim.

`native-artifacts-authority.inbox.test.ts` drives one managed artifact-origin
call through the real child server, real loopback work inbox transport, real
host pull and the real origin authority over the controlled Space peer. It
covers the exact admitted receipt, identical retry, retained replay after a
lost settlement, coded unavailability without the host owner, non-work refusal
before any traffic, and a missing-source refusal followed by the exact
admission. Like the checkpoint harness it makes no container isolation or live
inference claim.
