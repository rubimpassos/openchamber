# Private native judgment evidence

## Ownership

`createNativeWorkJudgment({ dataDir, admission })` owns immutable judgment
receipts for a native work root. Its private ports are:

```ts
context(sessionId: string): Promise<NativeWorkJudgmentContext>;
admit(sessionId: string, reviewId: string): Promise<NativeWorkJudgmentReceipt>;
read(sessionId: string, receiptId: string): Promise<NativeWorkJudgmentReceipt>;
revalidate(sessionId: string, receiptId: string): Promise<NativeWorkJudgmentReceipt>;
```

`context` supplies the exact capture an existing independent judge source must
retain before dispatch. `admit` reads that source through the mandatory verified
result port, parses its model text with `parseBotStageOutput('judge', ...)`, and
runs `admitBotJudgment` against current repository policy and required artifacts.
It creates no legacy item, stage, provider turn, route, tool or approval page.
`read` serves retained evidence. `revalidate` compares current authority and
repeats policy admission; its return remains evidence for a later action owner.

The private module and stored format are the affected contracts. Web, Electron
and connected mobile surfaces have no new mounted behavior. VS Code has no Bots
backend. Focused filesystem tests own this module's proof; the parent owns
combined checks and subsequent publication integration.

## Invariants

- `NativeWorkJudgmentAdmission.withCurrent` supplies an authoritative detached
  `NativeWorkJudgmentCurrent` under the private work lock. It contains local mode,
  the current full Bot definition, exact stored work binding, fresh adopted
  candidate/checkpoint/proof projection, current machine policy approvals and
  actual artifact-owner projection for the current producing round. Project
  registration, placement and checkout inspection remain with those owners.
  A failed projection throws; it cannot become an empty successful projection.
- Projection must not call correction or proof while holding the work lock.
  Those operations acquire their own ownership. Assemble their evidence first,
  then compare it against current checkout/checkpoint state through the trusted
  projection. This owner invokes neither correction nor proof.
- Admission requires an enabled Bot with its own `pr` or `merge` grant and an
  established native work root. Candidate HEAD, adopted result, native source,
  execution address and Space must agree with that root. Executed proof must
  match its configured command, expanded arguments and distinct captured commits.
  Legacy explicit absent proof remains evidence the judge must assess.
- `readVerifiedResult(reviewId, context)` resolves a retained independent,
  read-only judge run and its exact native result message. It returns
  `{ source: { reviewId, sessionId, messageId }, contextDigest, output }`.
  `contextDigest` is `digestMutationInput(context)` from that run's retained
  dispatch capture. The source owner must verify provenance and completed
  execution independently of model text, prompt claims or session display
  metadata, including that the source is neither the work root nor one of its
  correction auxiliaries. The evidence owner also checks the review ID,
  distinct source session and exact context digest.
- There is no default source verifier or native artifact adapter here.
  Production composition must supply both from their actual private owners.
  Legacy item artifact bindings cannot be fabricated for native work. For a Bot
  with required artifacts, an unavailable native projection blocks admission.
  A model's artifact verdict, rendered answer or claimed approval cannot supply
  presence, provenance or human consent.
- Artifacts carry immutable owner IDs, payload digests and the existing bounded
  presentation fields. Each configured requirement needs actual current-round
  presence before any verdict can persist. Existing policy admission then turns
  missing or negative model artifact verdicts into review and resolves people
  through the approved directory. Human policy always retains review.
- Repository policy is read from the registered host project, as in the legacy
  coordinator, with current approvals. Both old and new paths are evaluated by
  `evaluateRepositoryPolicy`. Current work, full Bot configuration, candidate,
  proof, artifacts and policy must match again after the source read and before
  a receipt write. `revalidate` checks the same capture and recomputed admission.
- Receipts retain exact root/Bot/project IDs, work and configuration digests,
  full candidate snapshot and association, artifacts, policy fingerprint,
  verified source IDs, normalized stage report and admitted judgment.
  Their IDs are `judgment_` plus the digest of all other receipt fields.
  Reads validate that digest and return recursively frozen data. One review ID
  has one immutable receipt; changed content refuses, and identical replay reuses
  it. Revalidation does not rewrite the receipt or imply a human answer.
- Version-1 per-root catalogs live in `<dataDir>/bots/native-work-judgment/`
  through the existing locked atomic adapter store. Each receipt is at most
  256 KiB. A catalog permits at most 4,096 receipts and 4 MiB of serialized JSON.
  Capacity refuses another receipt and preserves earlier evidence. No rotation,
  eviction, lifecycle deletion or new cleanup owner is installed, consistent with
  retained artifacts and native checkout reservations.
- Failed source reads, malformed reports/catalogs, stale captures, conflicts and
  failed writes preserve earlier receipts. No failure schedules execution or
  retries. A later explicit invocation uses the same review ID. This storage
  supports process reconstruction, with the adapter's existing atomic-rename
  guarantee, without a power-loss durability claim.

## Decisions

### Why verified source admission stays separate from model parsing

The existing stage report schema defines valid proposed evidence. Only a
privately recorded independent execution can establish where that evidence came
from; a syntactically valid `auto` response cannot establish that provenance.

### Why receipts retain context and require current revalidation

An immutable receipt survives source/session cleanup and supports history.
Automatic action requires the later owner to revalidate the receipt against
current work and policy, then apply its own publication/history and access
requirements. A retained `auto` verdict alone grants no action capability.

### Why capacity refuses instead of rotating

Receipt IDs can be referenced by later publication history. Silent eviction
would discard that evidence, so a full catalog requires explicit owner resolution
while preserving every existing receipt.

## Validation

`native-work-judgment.test.ts` uses real repository-policy reads, the existing
stage parser and judgment admission, and real locked catalog persistence.
Controlled private ports supply calculator work/proof/artifact projections and
retained independent results. Tests cover reconstruction, immutability, replay,
stale head/base/policy/work/configuration/artifacts/checkpoints/proof, source
association, access loss, missing required artifacts, human policy, malformed
model input and catalogs, source failure and capacity refusal.

Removing admission, source, artifact, freshness, immutability and conflict guards
and replacing the policy result made 21 focused assertions fail. The original
implementation was restored before the final focused run.

The fixture runs no Git, provider, repository command or account operation.
Runtime mounting, the actual independent review source, native artifact
composition and publication/history authorization remain with their owners.
