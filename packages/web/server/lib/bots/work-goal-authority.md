# Private work goal authority

## Ownership

`createBotWorkGoalAuthority` owns durable registration generations and exact
inference attempt receipts for a privately captured native work session. It is
unmounted. Construction performs no execution, subscribes to nothing and exposes
no route or model tool.

Its target is the existing `BotWorkQueueTarget`, captured by trusted composition
from `work.captureQueue` and the canonical work/session binding. It records the
Space, root, canonical session, Bot, project, registered host directory,
execution directory and captured provider. Session display metadata and child
HTTP inputs cannot register authority.

The existing session-goal owner retains objective storage, statuses, counters,
Pause, Resume, reservation and interruption transactions. Its persisted goal ID
cannot distinguish a Resume that reuses the same ID and reservation count.
`createSessionMetadataStore` serializes local metadata writes, and
`createGoalInterruptions.notifyGoalChanged` invalidates ticks and refunds in
memory. Neither supplies a private durable generation. This ledger fills that
gap without another goal state machine.

## Interface

```ts
register(target: BotWorkQueueTarget, change: BotWorkGoalChange): Promise<BotWorkGoal>
claim(target: BotWorkQueueTarget, attempt: BotWorkGoalAttempt): Promise<BotWorkGoalClaim>
settle(target: BotWorkQueueTarget, settlement: {
  attempt: BotWorkGoalAttempt
  outcome: BotWorkGoalOutcome
}): Promise<BotWorkGoalOutcome>
current(target: BotWorkQueueTarget): Promise<BotWorkGoal | null>
```

`current` reads the latest bound registration under the same short owner/file
locks. It supplies identity for the private lifecycle, never execution permission.

`register` accepts `{ changeId, goalId, inputDigest, previousGeneration }`.
Initial registration requires `previousGeneration: null`. A user Resume or
replacement supplies the exact current generation and a fresh stable `changeId`.
Resume keeps the logical goal ID; replacement can change it. The returned
`{ goalId, inputDigest, generation }` is identity data. Repeating a change
returns its original acknowledgement, including after another generation has
replaced it. Changed input under that change ID refuses. Replaying an old
registration never makes it current again.

An attempt includes that exact goal identity, a server-owned stable `attemptId`,
`kind`, SHA-256 `inputDigest`, `providerID` and `modelID`. Kinds are `fitting`,
`audit`, `audit-fallback`, `queued` and `continuation`; continuation additionally records
the positive `reservedTurn` count. Each fallback is a separate admitted attempt.
The caller hashes the complete normalized inference input, including selection,
objective revision and message/tail or reservation identity as applicable, with
the existing `botInputDigest`. It submits the exact same metadata at settlement.
The ledger stores none of the objective text, prompts, commands, credentials or
provider responses. A digest associates them with the captured operation.

`queued` records the native queue's stable admission `operationId` and whether
the operation is `prompt` or `command`. Its caller checks all attempts for that
queue operation, across generations, before dispatch. Pending and uncertain
attempts never resend; a submitted receipt completes the retained item without
another native operation. A known-unsent attempt permits a new ordinal only
after fresh admission. This uses the same version-1 ledger and capacity limits;
existing records need no conversion.

`claim` returns one of `{ kind: 'claimed' }`, `{ kind: 'pending' }` or
`{ kind: 'settled', outcome }`. Only the first records a new pending operation.
It has no bearer token or reusable execution handle. Trusted composition owns
dispatch separately and must never forward a claim acknowledgement to a child
as permission to infer.

Outcomes are `{ kind: 'known-unsent', code }`,
`{ kind: 'submitted', receipt: { id } }` and `{ kind: 'uncertain', code }`.
Submitted records acknowledge submission, not successful completion of the
model's work. Only the application dispatch owner may certify known non-dispatch.
An exception, timeout or lost acknowledgement supplies no such evidence.
Settlement requires an existing exact pending attempt and its current generation.
The private queued dispatcher may settle that exact pending queued attempt as
`known-unsent` after its generation was superseded, because its native request
boundary proved that nothing was dispatched. This exception changes bookkeeping
only; it authorizes no claim, send, uncertain refund or submitted-result rewrite.
A settled outcome is immutable; an exact replay returns the saved acknowledgement
even after Resume or access revocation. Replayed records authorize no execution.

## Invariants

- The new version-1 file lives at
  `<dataDir>/bots/work-goal-authority/<digest({ sessionId })>.json`. Keying by the
  canonical session makes a changed capture refuse rather than create a second
  goal owner for the same session. Other goal and Bot formats are untouched.
- `createBotAdapterState` supplies cross-process owner/file locks, same-directory
  temporary files, mode 0600, atomic rename and cleanup after failed writes.
  Only a missing file means no registration. Invalid JSON, version, identity,
  sequence or I/O failure throws and preserves prior valid state.
  This is process-restart durability, without a power-loss guarantee.
- Every metadata value is parsed before it receives authority. Descriptors and
  receipts are bounded. Each session retains at most 256 registration changes
  and 1024 attempts, refusing another write at capacity. Nothing is evicted,
  reset or silently reused.
- Generation numbers follow the persisted change order. Older expected
  generations cannot register a new change. Attempts bind their entire
  descriptor; reusing an attempt ID with another goal, input, model, provider,
  kind or reserved count refuses.
- Before a new claim, the required injected `withCurrentAccess(target, attempt,
  commit)` acquires the existing work/session owner lock and checks fresh
  application authority. It must check current Bot enablement/project access,
  exact private placement/session binding, archive state, refreshed permissions,
  current goal eligibility and the selected model's current application grant.
  It calls and awaits `commit` only while those conditions hold.
  Fitting is checked against the pending registration; audit and continuation
  require the existing goal to be active. An unavailable checker grant refuses;
  it cannot choose a different provider silently.
- The existing `assertQueueDispatch(target)` provides the work/session checks
  and permission refresh, but alone has no goal eligibility or checker grant
  check and does not hold the work lock through `commit`. Future trusted
  composition must supply those missing pieces; it cannot treat that function's
  successful return as a retained grant. The private `work-goal-owner.ts` supplies
  that composition through `withGoalAdmission` and current model-catalog checks.
- An exact pending or settled replay needs no new access check because it
  cannot claim execution. New claims check the current generation again inside
  the committed mutation, after asynchronous admission. At most one pending or
  uncertain attempt can remain in a generation; another attempt ID cannot
  turn uncertainty into an automatic retry. Known-unsent and submitted outcomes
  allow a separately identified, freshly admitted later attempt.

## Lock and lifecycle order

Admission preflight reads the goal record under its short adapter owner/file
locks, then releases both. The new-claim path enters `withCurrentAccess` before
acquiring the goal record owner lock again. The required order is work/session
owner, goal-record owner, then short adapter file locks. Registration and
settlement take the last two only. They never call back into the work owner.
Independent instances use the same cross-process locks; concurrent duplicate
claims yield one `claimed` result and one replay.

Trusted composition serializes user Pause, Resume and replacement with that
same work/session owner used by admission. Pause retains the existing
metadata-before-abort ordering; a subsequent new claim observes its ineligible
goal. Resume/replacement registers the new generation under that lock before
publishing the existing goal transition or waking its loop. A failed later
metadata write leaves a newer generation that invalidates the old work; retry
the same change and finish that existing transition. Never roll back the
generation or mint another change ID for an uncertain registration response.
No lifecycle state is duplicated in this ledger.

All locks are released when `claim` resolves. Provider I/O happens afterwards,
outside this owner. Settlement takes its own short lock and cannot complete a
pending attempt from a superseded generation. A completion racing Pause can
record its actual outcome without changing paused metadata. Resume/replacement
prevents an older completion from mutating the newer attempt.

A known-unsent continuation receipt is evidence for the existing interruption
transaction to return that exact reservation while preserving concurrent
metadata changes. It is not a refund itself. The private runtime binding checks
the persisted generation at that metadata transaction's commit point.
Replaying a receipt after restart does not automatically refund or resend.
This module mounts no loop, fitting, audit, continuation or queue.

The unmounted host adapter in [work-goal-inference.md](work-goal-inference.md)
now composes fitting and small-model audit claims with the existing captured
generation executor. The private goal host also composes continuation claims with
the captured native prompt and exact acknowledgement. Production goal and queue
mounts remain disabled pending runtime proof.

## Decisions

### Why generations supplement the existing goal owner

The existing ID and in-memory replacement marker already own ordinary goal
transitions. A private monotonic generation distinguishes the same-ID Resume
after reconstruction while leaving those transitions with their current owner.

### Why inference receipts have their own bounded descriptor

The existing effect runner supplies stable digests and the prepared-before-I/O
and immutable-receipt conventions. Its effect schema accepts repository/service
effects and session create/prompt, and its authority schema names service
identities. It has no goal generation, audit/fitting kind or reserved-turn
identity. Encoding these attempts as those effects would invent authority.
This owner reuses its digest and the shared adapter durability; it executes
no effects and provides no reconciliation dispatcher.

### Why a pending claim stays closed after reconstruction

A process can stop after dispatch but before saving its receipt. Pending and
explicitly uncertain records therefore replay as retained outcomes and prevent
another execution in that generation. An independent authoritative
acknowledgement can settle a still-current pending record. An explicit user
Resume/replacement can create a new generation; automatic recovery cannot.

## Validation

Run the disposable disk suite from the web package:

```sh
bun run test -- server/lib/bots/work-goal-authority.test.ts --maxWorkers=1
```

It exercises the real adapter locks and files, restart replay, exact metadata,
generation changes during admission, fresh access/Pause refusal, competing
instances, known-unsent/submitted/uncertain outcomes, immutable acknowledgements,
malformed files and failed rename cleanup. The compiler belongs to the parent
combined validation. These checks establish private persistence behavior, not
mounted inference, live provider grants, a Space boundary or queue enablement.
