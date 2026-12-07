# Native checkpoint evidence checkout scope

## Ownership

`createNativeCheckpointEvidenceRead` supplies the private native owner's
`withCheckpointEvidence(request, admission, operation)` method.
The request reuses `NativeCheckoutAdoptionRequest`: exact registered project,
native owner, recorded native Space association and immutable result SHA.
The read never calls adoption, ordinary resolution or repository inspection.

The existing owner's `locked`, `read` and `verifyCheckout` remain the only
descriptor, identity and topology authority. The callback receives a frozen
`NativeCheckpointEvidenceBinding` containing only directory, project path/ID and
native owner. Agent checkpoint validation owns the existing sidecar/start,
promotion, pins, actual parent and regression-file checks inside this scope.

## Invariants

- Current admission and registered project identity are checked before and
  after the callback, under the existing native checkout lock. The owner checks
  the stored native key, directory and Git filesystem identities, repository,
  branch and worktree topology through its existing verifier.
- Ready records retain normal immutable evidence behavior. An adopting record
  is admitted only for its persisted exact result SHA, Space ID and native
  source. A request supplies a candidate to compare, never pending-intent
  authority. Missing, preparing, mismatched or malformed owners refuse.
- The complete stored descriptor must remain equal after the read. The callback
  cannot re-enter this checkout lock and must read immutable evidence only.
- Neither this scope nor Agent evidence writes refs, index, files or
  descriptors, repairs state, materializes a tree or reports adoption success.
  Local dirt or incomplete materialization remains for the adoption owner's
  existing checks to accept or refuse.
- Ordinary `resolve`, `inspect` and `withRead` remain ready-only. No publication,
  proof or generic remote read/exec operation gains the pending-state exception.

## Decisions

### Why pending evidence has its own private scope

The sealed correction ledger must reverify its retained immutable candidate
before it resumes an interrupted adoption. Using normal resolve blocks that
sequence; relaxing repository reads would let unrelated operations consume an
unfinished checkout. A scope bound to the persisted exact association/result
permits only the required immutable read and reuses the original lock/verifier.

## Validation

`../agent-server/bot-service-native-checkpoint-recovery.test.js` exercises
authenticated real-Git evidence at persisted-intent and materialized-but-unsettled
points. Reads preserve the exact descriptor and both checkouts; regular readers
still refuse and exact adoption resumes. Refusal rows cover another result,
Space, stored source, owner, missing/preparing descriptor and missing result pin.
Disposable helper copies remove the result guard and the lock separately; the
same refusal/exclusion probes must fail, then pass against the original.

The existing split host checkpoint test reproduces sealed-ledger recovery
without changing the ledger. It resumes the exact fix with 2 checkpoint exports,
0 replacement exports and no ordinary resolve during recovery.
