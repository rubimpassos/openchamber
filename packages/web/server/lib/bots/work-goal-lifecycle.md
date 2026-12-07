# Private native goal lifecycle

## Ownership

`createBotWorkGoalLifecycle({ dataDir, work })` is one private local host port for
native Bot work sessions in their recorded Spaces. Roots and eligible native
auxiliaries retain separate canonical goal owners. It uses the real
`createBotWorkSessions` owner, `createSessionGoal`, captured small-model backend,
inference adapter and durable attempt authority. It starts no loop, subscription,
continuation, queue, route or UI projection.

Captured split Space work uses the same lifecycle with the explicit
`work.splitQueueAdmission(withMainAdmission)` overrides described in
[the queue handoff contract](work-queue.md#ownership). Construction alone enables
nothing; the ordinary work owner keeps its existing local-only goal admission.

The host record owns authoritative goal metadata. The existing goal payload,
fitting rules, objective limit and inline storage fallback remain shared.
The child session's goal metadata is untouched. Ordinary goals and other sessions keep
their existing owner. Initial admission refuses an existing child goal instead
of taking it over.

`work-goal-lifecycle-state.ts` owns the parsed durable command and transition
format. `work-goal-owner.ts` owns shared locked state, captured reads and
admission. The lifecycle owns its command execution and recovery.
`work-goal-controls.ts` projects this owner's goal into captured native session
reads and admits Pause, Resume and native interruption under the same work lock.
The opt-in host exposes these operations through its existing conversation guard;
constructing the lifecycle alone still mounts nothing.
Route matching retains Express's optional trailing slash. A captured list with
a different directory refuses before child forwarding. Exact registered archive
session reads retain the existing host inspection path without live Space
admission or authority to mutate that archived session.

## Port

```ts
const goals = createBotWorkGoalLifecycle({ dataDir, work });
const active = await goals.apply(sessionId, {
  action: 'create',
  changeId: 'stable-create-id',
  expected: null,
  preparation: { objective, tokenBudget: null, modelID },
});
const paused = await goals.apply(sessionId, {
  action: 'pause', changeId: 'stable-pause-id', expected: active.registration,
});
const resumed = await goals.apply(sessionId, {
  action: 'resume', changeId: 'stable-resume-id', expected: paused.registration,
});
```

`replace` takes an exact current `expected` registration and a new `preparation`.
`read(sessionId)` returns the captured target and latest durable change.
`readSessionMetadata(sessionId)` returns this owner's goal namespace when
applied, or null while preparation is unavailable. It is not a complete child
session metadata snapshot and must not replace unrelated namespaces.
`read(sessionId).goal` and metadata reads include the current runtime snapshot;
`change` remains the immutable command receipt.
`recover(sessionId)` completes that same pending change without minting another
identity or generation. An applied change replays its immutable result, including
after a later replacement, without becoming current again.

`readObjective(sessionId)` resolves the applied goal's stored objective through
its captured Space, or its existing inline fallback. An unavailable or changed
file refuses; it does not select a host file.

`project(target)` returns the actual captured native session with only
`metadata.openchamber.goal` replaced and the trusted top-level wire marker
`openchamberGoalProjection: 'projected'`. Any copied child marker is overwritten.
`project(target, publish)` invokes its optional synchronous publication callback
under the same owner lock. This is the parent host's integration point for native
`session.metadata.updated` or existing control-event publication; the marker goes
beside metadata in the chosen event's `data` or `properties` respectively.
`projectMetadata(target, metadata)` applies
the same namespace rule to an already read record. Both recheck current work
admission. Unrelated metadata remains the captured child's state.

`projectChildMetadata` is the separate read-only port for accepted child list
rows and metadata events. It uses the same durable lifecycle record and lock:

```ts
const result = await goals.projectChildMetadata({
  source: { sessionId, spaceId, directory },
  metadata: childMetadata,
  access: { readBot, listProjects },
  publish: async (metadata) => publishAcceptedMetadata(metadata),
});
```

`source` comes from the host's already accepted Space/session association, with
the exact row directory. It is never inferred from child metadata. The existing
`createBotWorkGoalQueues(...).goals` exposes the same method through its lifecycle.
No new constructor capability or route is required. Omit `publish` for a list
read. For event ingress, the optional callback is awaited while the lifecycle
owner remains held; it receives the complete projected metadata record.

The result distinguishes three cases:

- `ordinary`: no private goal record exists. Keep the original row or event,
  including its goal and all display metadata. A privately registered work
  without a private goal remains ordinary for this purpose.
- `projected`: `metadata` replaces only `openchamber.goal` with the persisted
  current payload. Pending preparation projects null. Runtime settlement,
  Pause and completed goals retain their saved status and counters.
- `unavailable`: a private record cannot be read, its exact work/root/Space
  association differs, current Bot/project access refuses, or child metadata is
  malformed. `code` identifies the refusal; no metadata is returned and read or
  admission failures do not invoke publication. A failed publication also returns
  unavailable. Keep prior authoritative goal state and continue unrelated rows. Never treat
  this as `ordinary`, fall back to the child goal, or replace host goal state
  with an empty success.

The refusal code is a stable typed union. `BOT_PROJECT_ACCESS_REQUIRED` names a
known disabled Bot or missing grant, `BOT_DEFINITION_REQUIRED` a confirmed deleted
Bot, and `BOT_WORK_GOAL_PROJECT_REGISTRATION_CHANGED` a successfully read current
project list without exactly one registration at the captured host path.
These codes are returned only after exact durable work/root/source checks.
Transient I/O, unreadable private state and a wrong returned Bot identity stay
unavailable; unknown errors never establish revocation. The Spaces projection
adapter maps those three confirmed refusals to the `revoked` wire marker.

Read admission requires an enabled Bot with its exact ID, a current project
grant, and exactly one current registration of that project at the recorded
host path. Existing `read`, `pr` and `merge` grants all allow this persisted
projection. Missing definitions or grants refuse conservatively; this port adds
no read-after-revocation capability. It checks the durable work and root records,
including private auxiliary parent/main association. Child lineage and automation
markers supply no authority.

Projection of an accepted cached row works while its Space is stopped or
unreachable and while the native session is archived at the captured address.
It reads no native session, catalog, provider or Space runtime, restores no
grants and writes no native permissions. This does not establish current
activity or authorize inference. An imported host archive has a different
directory and remains with the archive owner; this port refuses that address.
The caller owns list completeness, stale marks and the existing archive path.

`control({ target, registration, action, changeId, signal, isCurrent })` requires
the exact registration selected at request admission. Pause and Resume reuse the
existing lifecycle commands while retaining the admitted work lock. Direct Stop
pauses an active goal before the native interrupt. An interrupt with `resume=true`
keeps the existing goal status and verifies the current captured provider/model
before native retry. A stale registration, failed persistence, revoked scope or
closed owner cannot fall through to the child's goal owner.

`inference(sessionId, { registration, requestId, kind })` supplies the actual
captured backend for an active `audit` or `audit-fallback`. The internal fitting
path uses the same port with its pending generation. This operation does not
schedule a check or send a continuation.

`bindRuntime(sessionId, registration)` binds current reads, conditional
runtime writes and continuation dispatch to that exact registration. The private
[audit host](work-goal-audit-host.md) consumes it with the existing tick runtime.
Its optional persisted runtime snapshot adds progress and settlement fields
without changing historical command receipts.

## Invariants

- The required work owner holds its existing canonical session owner lock during
  admission and each lifecycle commit. It verifies a captured native session and
  its privately captured root association, the
  exact private binding, current Bot enablement and project access, archive
  state, permission refresh, captured provider and current Space readiness.
  Every inference claim also reads the current model catalog and requires the
  exact selected model to remain enabled in that provider.
- A new command first persists its stable descriptor in
  `<dataDir>/bots/work-goal-lifecycle/<digest({ sessionId })>.json`, then
  registers its generation in the existing authority, then acknowledges that
  generation in the lifecycle record. Restart repeats the same registration.
  The input, goal ID, objective key and creation timestamp cannot change under
  an existing `changeId`. Every explicit transition, including Pause, advances
  the private generation. No generation is rolled back.
- The record is version 1, mode 0600, parsed on read and bounded to 256 changes.
  Existing atomic adapter writes preserve prior valid state and remove failed
  temporary files. No history is evicted. An unreadable or malformed record
  refuses operation instead of becoming empty state.
- The lifecycle stores an SDK fitting result before acknowledging its attempt.
  If the ledger receipt write fails, recovery settles that exact recorded
  attempt and uses its retained result. If the result itself was lost before
  durable storage, the pending claim prevents another model request. Explicit
  Resume or replacement can create a new generation; recovery cannot replay
  that uncertain effect.
- Fitted criteria are retained before objective storage. A failed activation
  write therefore recovers through the same preparation helper and objective
  key without fitting again. The helper's private identity binds its returned
  payload to the host's stable goal ID and timestamp.
- Activation, Pause, Resume and replacement commit the exact current generation
  and existing goal payload together in one host record. Resume keeps the
  logical goal ID and existing counters, resets the ordinary continuation count
  and sets `statusReason: 'resumed'`. Pause retains the existing goal fields.
- A Pause during fitting has no active payload yet. It durably records the
  paused pending objective with `goal: null`; explicit Resume prepares that same
  logical goal under a new generation. A late fitting or objective response
  cannot activate a superseded generation.
- Objective storage uses the existing Space objective route with a stable
  `botgoal_<digest>` key for each preparation. Resume of an already prepared goal
  retains that key. A delayed old write can affect only its own objective.
  The normal canonical session-keyed objective format is unchanged.
- Current-owner and local preparation persistence refusals use an explicit
  admission error before ordinary storage fallback. An ordinary captured
  objective storage failure retains the existing inline fallback.
- Queued preparations optionally retain their native `queueOperationId` in the
  same version-1 record. Pause and Resume carry it forward. The existing attempt
  ledger owns initial native delivery confirmation; absence from the queue never
  establishes that a prompt was sent. `work-goal-queued-dispatch.ts` owns this
  private native-dispatch boundary and refuses uncertain delivery replay.

## Lock order

The order is the existing work/session owner, lifecycle record owner, short
lifecycle file locks, then the goal authority owner and its file locks. File reads/writes release their
locks before another owner is entered. Admission preflight releases its goal
authority lock before acquiring the work owner, as the ledger already requires.

The explicit split admission takes the existing main owner before the existing
work owner, matching main-to-work creation. Its parent-supplied main admission
body runs inside that held main owner and must not reacquire it. Root dispatch
and auxiliary admission reuse current split project and placement checks.
No work lock calls the locking public main admission.

Each captured fetch revalidates current admission before effects. A fetch
retained by fitting or audit after the original callback completes reacquires
main then work admission and compares the complete captured target. It cannot
reuse an expired lock scope or redirect to a different Space/provider.
That preflight releases both execution locks before awaiting inference, so a
pending model response cannot block lifecycle admission. Native continuation
inside an active admitted callback retains its existing bounded send/ack lock.

Model inference and Space objective writes run after releasing the work owner.
Their result callbacks reacquire it and compare the exact current generation
before saving. No work owner is held while calling the inference adapter, whose
admission needs that same owner.

Native continuation keeps the work and lifecycle owners through its bounded SDK
send and acknowledgement commit, after the attempt claim has released its locks.
Interruption cleanup can take the lifecycle owner alone, without work admission,
only for an exact turn refund or Pause. It checks the registration at commit;
no denied execution grant prevents cleanup or becomes inference permission.

Read-only projection takes only the lifecycle owner. The immutable work and root
bindings use short file reads whose locks are released before current project
admission and publication. It never acquires the execution work-owner lock.
Its awaited publication callback must not call a goal or work-owner operation,
including reads that enter execution admission: those paths acquire the same
lifecycle owner and would deadlock. The caller supplies ordered ingress; the
callback lets that ingress publish before a newer goal commit can acquire the
owner. There is no second projection cache or persisted state.

## Decisions

### Why goal metadata commits on the host

The current native Bot authority lives on the host. Committing goal metadata and
the pending command in its existing atomic adapter store makes interrupted local
writes recoverable without trusting a child metadata response. Child metadata
is combined with the host goal for reads without becoming another goal writer.

### Why controls pin the registration at admission

The existing renderer sends unconditional merge patches and a separate native
interrupt. The server selects the current registration for each request and
retains it through dispatch. It cannot infer a correlation between those two
requests. A registration replaced while an admitted operation waits must refuse
instead of controlling the later goal.

### Why controls return the admitted session snapshot

Pause and Resume commit their host-owned goal before replying. The response
projects that committed goal onto the session snapshot read during admission,
so a later Space read cannot turn a successful transition into an HTTP failure.
Stop without `resume=true` returns only the native interruption result and skips
that session projection read; its captured interrupt effect still rechecks the
native session, archive state, current grant and permissions before dispatch.
Stop with `resume=true` retains the session read because it validates the
captured model before retrying the native turn.

### Why child list and event projection has its own read admission

Execution admission refreshes native permissions and requires a live,
unarchived session. Accepted list snapshots can outlive that runtime. Checking
the private goal/work association and current registered project grant reads
the persisted goal without those execution effects. A known unavailable result
preserves the host's authority while the caller continues unrelated records.

### Why unrelated metadata retains the child's conditional writer

Context-pin requests compare a complete record that includes the projected host
goal. The host compares that record while holding its goal owner, then forwards
the non-goal patch with the child's original record to the existing conditional
writer. A conflicting child update returns a projected conflict record. Plain
non-goal patches reuse the child's existing metadata parser and merge queue.

### Why objective files have preparation keys

The existing objective PUT overwrites a session-keyed file without a conditional
generation check. A lost or delayed response cannot prove that an old write has
ended. Separate stable preparation keys preserve replacement state while reusing
the real objective storage route and the scoped backend's objective read port.

### Why the fitting result is saved before its ledger receipt

A submitted receipt contains no model text. Without a durable result, a failed
later metadata write would require either refitting an already submitted effect
or abandoning recovery. The private returned-result callback saves that result
before settlement; recovery performs settlement and storage, never another send.

## Remaining composition

Production runtime startup remains unmounted. The private goal host now
composes scoped tick/activity/message/recovery reads, host state and admitted
native continuation. Production
Space reconnect routing uses the opt-in host's recorded work set. Its existing
HTTP guard now projects individual session/metadata reads, Space-scoped session
lists and the unscoped session-keyed objective read, and intercepts existing
metadata Pause/Resume and native interrupt requests. The renderer's separate
Pause-then-interrupt sequence remains intact. Unsupported goal edits, clear,
manual completion and conditional goal patches refuse before child forwarding.
Ordinary goals keep their existing routes.

Global merged session lists and child metadata events have opt-in host-goal
projection ports at their existing composition boundaries, documented in
[Spaces sessions and events](../spaces/DOCUMENTATION.md#sessions-and-events).
They share the trusted success, unavailable and revoked mapping. The opt-in
host's `workGoalProjection` binds both ports to this same queued owner and its
current Bot/project readers. The event adapter supplies the existing publication
callback while this owner's lock is held. Host lifecycle changes inject marked,
captured native metadata events into the same global hub. The guard does not
own either path. Production mounting and final runtime proof remain with the
parent, as described in [host composition](host-composition.md).

Private continuation uses the existing tick's reservation
and interruption refund, with exact durable attempt identity. The native composer queue and
`prepareGoalInCapturedSpace` are now connected privately through
[the queued goal composition](work-queue.md). It uses the queued item's stable
operation ID and defers tick activation until delivery succeeds. The ordinary
work-session preparation port and production/public mounting remain closed.
Split Space ownership requires the explicit admission port with the private
split owner's `withMainAdmission` callback above. The parent still owns its
host/runtime mounting.

Web, Electron, hosted mobile and Capacitor keep their existing server behavior.
VS Code has no native Bot goal owner.

## Validation

The focused lifecycle tests use the real work/session and placement owners,
SDK, generation executor, goal preparation helper, objective HTTP handler,
filesystem storage and attempt ledger against a controlled Space wire peer.
They use no credentials, provider, Docker, Git or external service.

`host-work-goal-controls.test.js` drives authenticated existing session, metadata,
objective and interrupt paths through the constructed opt-in host, real metadata
parsers, SDK and controlled captured Space. It covers Pause ordering, native
retry, persistence and child failures, scope refusals, ordinary goals, conditional
pins, stale registrations and shutdown before native dispatch.
`work-goal-controls.mutation.test.js` removes sibling preservation, Pause ordering,
the unnecessary Stop preflight read and registration checks in disposable copies
and requires those proofs to fail.

`work-goal-projection.test.js` exercises the read-only port through real durable
goal and work owners, including reconstruction, ordinary goals, root/auxiliary
association, current grant and registration refusal, malformed records, pending
and settled payloads, stopped/archive snapshots and awaited publication.
No native request is allowed during the projection. Its disposable mutation
checks remove read-admission and namespace preservation independently.

The parent owns the combined compiler and runtime validation.
