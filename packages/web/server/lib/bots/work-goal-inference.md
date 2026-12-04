# Private work goal inference

## Ownership

`createBotWorkGoalInference` composes the existing captured small-model backend
with `createBotWorkGoalAuthority`. It is an unmounted host-only adapter for
objective fitting, audit and audit fallback. Construction starts no request,
loop, subscription, provider, queue or public action.

The private caller supplies an already registered `{ target, goal }`, a stable
`requestId`, the inference kind, the durable authority and one captured Space
client with its settings and catalog readers. `readCurrent()` resolves current
private goal eligibility, project access and placement, returning the current
`{ target, goal }` or null. It must not derive authority from child metadata,
HTTP inputs or a retained receipt. The authority's existing `withCurrentAccess`
still owns its work/session lock, permission refresh, current project access,
goal eligibility and exact selected-model grant checks.

The adapter exposes the existing `generateSmallModelText` and
`describeSmallModel` contracts. It supplies the bound session when omitted;
a different session refuses before generation. The backend always binds the
execution directory and client, even when generation options name another
directory. The actual resolved provider must match the captured provider.
Settings, title-agent and explicit model choices cannot broaden that grant.
No dependency or refusal selects a host client, catalog, settings or provider.

## Invariants

- Each actual SDK generation passes through existing per-request admission.
  Every request compares the current target and durable generation, including
  the objective digest, then claims its exact attempt through the ledger.
  After the claim, current eligibility and binding are checked once more before
  the SDK send. The injected client must already address that exact Space and
  carry its execution-directory header; this adapter does not rebuild transport.
- The attempt ID is `botInputDigest({ requestId, attempt })`, where `attempt`
  is the shared generator's zero-based send ordinal. Its input digest includes
  the bound target and goal, inference kind, request ID, final normalized prompt,
  actual provider/model/variant/source, session, directory and both retry
  ordinals. Deadlines and signals are execution controls, not persisted content.
  The ledger stores only descriptors and digests.
- Only a new `claimed` result enters the private dispatch callback. Pending and
  settled replays refuse execution, including after reconstruction. No child
  receives that callback or can supply a claim result to it. Repeating a stable
  request cannot send again, even after a known-unsent outcome.
- The optional dispatch callback returned by small-model admission surrounds
  one existing SDK call. It awaits durable settlement before the generator can
  use an answer, retry malformed JSON or enter catalog retry handling.
  A returned SDK result records `submitted` with its stable host attempt ID.
  That receipt acknowledges the observed request result, not model correctness.
- Cancellation observed locally before invoking the SDK is `known-unsent`.
  Current-owner refusal after a claim is also known unsent because this host
  callback has not invoked the SDK. Neither implies an automatic resend.
- Every thrown SDK failure, including timeout, transport failure and a catalog
  rejection, is `uncertain`. An error name, HTTP status or child response cannot
  certify non-dispatch. The existing generator may enter catalog retry handling,
  but the next admission encounters the ledger's unresolved attempt and refuses
  another effect. Structured retries after returned answers each receive a new
  exact claim and receipt.
- Authority failures use the local `SmallModelAdmissionRefusedError`, retaining
  the original cause. They occur outside provider retry and timeout conversion.
  Provider failures keep their ordinary error/timeout handling. Failed receipt
  writes leave pending authority and refuse further execution.
- A private `onReturned({ attempt, text, source })` callback may save a returned
  result before ledger settlement. Its failure is an admission failure and leaves
  the claim pending. The lifecycle uses this to recover a retained result and
  settle its exact receipt without another request. No child receives the hook.

## Decisions

### Why admission includes a private dispatch callback

The original pre-send decision could save a pending claim but could not observe
whether cancellation prevented the SDK call, it returned, or its outcome was
lost. A callback around that same call supplies settlement without another
generation loop or a transport change.

### Why catalog failures retain uncertainty

The captured SDK exposes a thrown error without a host-owned dispatch receipt.
Treating that error as known unsent would grant replay from an uncertain outcome.
This adapter therefore blocks that resend. Restoring it requires a trustworthy
dispatch acknowledgement from the existing application executor; interpreting
more error fields cannot supply one.

### Why the caller supplies the operation identity

A fresh random ID on every invocation would let reconstruction evade an exact
receipt. The private goal owner must retain the same request ID for the same
logical inference, and choose a new one only for an independently admitted later
operation. The adapter does not persist model text or replay an answer.

## Remaining composition

The private [goal lifecycle](work-goal-lifecycle.md) now registers generations
under the existing work/session lock and owns pending fitting, captured objective
storage, host goal metadata, Pause, Resume and replacement. It remains unmounted.
Runtime audit inputs still need the current objective revision and tail identity.
Classifier admission remains separate.

Activity, session/message and recovery reads still need the captured goal
execution backend and owner event lifecycle. The existing goal state needs its
authoritative UI projection. Continuations still need generation-bound admission
after reservation and the final tail check, captured dispatch, durable outcome
settlement and the existing exact-reservation known-unsent refund transaction.
`prepareGoalInCapturedSpace`, knowledge/metadata composition and the native
composer queue remain unmounted. Ordinary goals and queues are unchanged.

Web, Electron, hosted mobile and Capacitor retain their existing server behavior.
VS Code has no Bots goal owner. No production runtime is changed by this adapter.

## Validation

From `packages/web`:

```sh
bun run test -- server/lib/bots/work-goal-inference.test.ts server/lib/bots/work-goal-authority.test.ts server/lib/small-model/backend.test.js --maxWorkers=1
```

The controlled tests use the real SDK, shared generation executor, durable disk
ledger and audit parser with a local wire peer. They cover exact records,
structured retries, current grant/binding refusal, cancellation, uncertainty,
reconstruction and failed receipt writes. These are application composition
checks without services, credentials or provider effects. The combined compiler,
mounted goal owner and live Space behavior belong to the parent integration.
