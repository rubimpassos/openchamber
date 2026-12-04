# Private native goal lifecycle

## Ownership

`createBotWorkGoalLifecycle({ dataDir, work })` is one private local host port for
native Bot work sessions in their recorded Spaces. Roots and eligible native
auxiliaries retain separate canonical goal owners. It uses the real
`createBotWorkSessions` owner, `createSessionGoal`, captured small-model backend,
inference adapter and durable attempt authority. It starts no loop, subscription,
continuation, queue, route or UI projection.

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
`metadata.openchamber.goal` replaced. `projectMetadata(target, metadata)` applies
the same namespace rule to an already read record. Both recheck current work
admission. Unrelated metadata remains the captured child's state.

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
  admission and each lifecycle commit. It verifies a local native session and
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

Model inference and Space objective writes run after releasing the work owner.
Their result callbacks reacquire it and compare the exact current generation
before saving. No work owner is held while calling the inference adapter, whose
admission needs that same owner.

Native continuation keeps the work and lifecycle owners through its bounded SDK
send and acknowledgement commit, after the attempt claim has released its locks.
Interruption cleanup can take the lifecycle owner alone, without work admission,
only for an exact turn refund or Pause. It checks the registration at commit;
no denied execution grant prevents cleanup or becomes inference permission.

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

Global merged session lists and child metadata events still need host-goal
projection at their existing composition boundaries. The guard does not own
either path. Publishing full metadata on host goal changes alone cannot prevent
a later child record from replacing it. Production hub injection and final
runtime proof remain with the parent.

Private continuation uses the existing tick's reservation
and interruption refund, with exact durable attempt identity. The native composer queue and
`prepareGoalInCapturedSpace` are now connected privately through
[the queued goal composition](work-queue.md). It uses the queued item's stable
operation ID and defers tick activation until delivery succeeds. The ordinary
work-session preparation port and production/public mounting remain closed.
Split ownership is unsupported here.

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
`work-goal-controls.mutation.test.js` removes sibling preservation, Pause ordering
and registration checks in disposable copies and requires those proofs to fail.

The parent owns the combined compiler and runtime validation.
