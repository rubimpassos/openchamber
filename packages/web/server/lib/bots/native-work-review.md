# Private native review source

## Ownership

`createNativeWorkReview({ dataDir, backend, candidateSource })` owns one explicitly
requested bounded host-diff review and its retained native result. Its result
matches `NativeWorkJudgmentAdmission.readVerifiedResult`, but this mode does not
provide full repository-context review. It creates no item,
stage, public route, timer, retry, result delivery or publication capability.

`start(reviewId, context)` captures the judgment owner's exact context, allocates
a distinct reviewer and prompt, persists unknown dispatch before native creation,
then uses `createNativeSession` and the captured SDK client. `read(reviewId)`
returns frozen retained evidence. `readVerifiedResult(reviewId, context)` admits
only an acknowledged dispatch with an exact successful native turn, or the
already retained completion.

The risks are a private web module contract, a new persisted format and native
session dispatch. The consumer is the existing private judgment source port.
Focused SDK/HTTP and filesystem tests cover that composition. No public export
or existing ordinary review, dispatch or judgment format changes.

Web, Electron, hosted mobile and Capacitor gain no mounted behavior. VS Code has
no Bots backend. Runtime scheduling, current authority composition and actual
Space validation remain with the parent integration.

The required `NativeWorkReviewCandidateSource` is a private host authority port:

```ts
{
  kind: 'host-diff';
  id: string;
  read(request: { sessionId: string; resultSha: string }): Promise<
    Pick<NativeWorkJudgmentContext['candidate'], 'resultSha' | 'association' | 'snapshot'>
  >;
}
```

The reader must resolve independently retained, checked host commit evidence for
that exact root and result. It receives no claimed diff or mutable execution
directory. There is no default implementation and no fallback to Space files.
The existing `readCheckoutSnapshot` creates the host diff from exact Git
objects, and the native proof owner compares the entire checked snapshot with
the adopted correction. Production composition must retain and read that
evidence through its actual owner. The concrete local source port is
`createNativeWorkCorrection(...).readSealedCandidate`: bind `read` directly to
that method and give the composed source a stable private ID. It reads only an
existing v2 sealed and already-adopted candidate under the correction and checkout
owners' locks. It never invokes export, adoption, proof or review execution.

## Invariants

- The required backend is an already captured placement, scoped SDK client and
  concrete model/agent selection. Its Space and directory must equal the
  judgment context's execution address. Its identity and selection must match
  the durable capture after reconstruction. There is no local client factory,
  host transport fallback or provider selection in this module.
- `backend.assertCurrent(context)` must perform current owner admission for the
  captured backend, project, Bot and review context. `readWorkBinding` comes from
  the actual private work-session owner; failures throw. The current root must
  match the context's work fingerprint, and the reviewer must have no work
  binding at all. That excludes both work roots and correction auxiliaries.
  Neither session display metadata nor a model's independence claim supplies
  authority.
- Before creation and collection of a new result, the independent candidate
  reader must return the exact adopted result, native source association and
  full snapshot captured by judgment, including head, base, changes and diff.
  The diff is bounded to 64 KiB of UTF-8 and is never truncated. The durable
  `candidateView` records `kind: 'host-diff'`, the source-owner ID, head/base
  commits and full snapshot digest. Reconstruction checks that view against the
  immutable context and the selected source owner.
- Native creation installs the denials of `scanPermissions(false, [])` with
  every allow removed. All tools are disabled, including filesystem reads,
  search, skills, shell, edits, delegation and external tools.
  The native session's ID, absent native parent, directory and exact permissions
  are checked after creation and immediately before the prompt, and again
  before collecting a new result. This is ordinary native session policy, not
  a new container enforcement guarantee.
- Before inference and collection, the native model, variant and agent must
  match the capture. The final assistant must name that same selection, and
  selection changes after the saved prompt refuse attribution.
- The owner uses a fresh session, plain SDK prompt and no knowledge sync,
  snippets, goals or inherited operator-child instructions. The entire captured
  context, including the checked diff, is in the exact saved prompt. The mutable
  workdir is only the admitted execution address and is never a candidate reader.
  Before sending, bounded native history may contain only selection records.
  The baseline is explicitly `null`.
- Persisting `unknown` precedes session creation. Only an acknowledgement naming
  the exact prompt ID permits `ready`. Missing, different or lost
  acknowledgements, creation uncertainty and a failed ready write preserve
  `unknown`; repeating start returns that record without creating or sending
  again. Even a later native success cannot convert unknown dispatch to evidence.
- A result requires authoritative absence from native active sessions, the exact
  prompt ID and text in the descending 50-record page, one successful native
  idle at its newest boundary, and a final completed assistant reply with
  `finish: stop`. Duplicate identities, foreign input, older execution,
  extra idle boundaries, malformed records, missing history, failed reads and
  failed/interrupted execution refuse. A model-written completion claim has no
  role in settlement. Between the prompt and idle only assistant records are
  accepted; their content may contain text and reasoning, never tool operations.
- `native-work-review-turn.ts` reuses `readDispatchOutcome` for native outcome
  semantics and retains the exact assistant and idle IDs. Its fresh one-prompt
  protocol is deliberately narrower than ordinary auto-review attribution, so
  the existing auto-review loop and dispatch collector remain unchanged.
- Exact assistant text is retained without trimming or truncation. Empty output
  and output exceeding 128 KiB of UTF-8 refuse. Context, prompt, root/reviewer
  identities, selection and backend capture remain immutable. A completed record
  includes a digest of its capture and result, validated on reconstruction.
- Version-2 records live under `<dataDir>/bots/native-work-review/`, one locked,
  atomic adapter-state record per review ID, at most 1 MiB each. There is no
  rotation or automatic deletion. The explicit caller owns how many reviews it
  starts; this unmounted owner adds no scheduler or global retention policy.
  Storage supports process reconstruction, not a power-loss durability claim.
- Version-1 records lack verified candidate provenance and are refused intact.
  They cannot be migrated by assuming that their mutable workdir represented the
  sealed commit. New explicit review IDs use the new format; earlier files are
  neither rewritten nor automatically dispatched again.
- A failed initial write starts nothing. A failed completion write preserves the
  acknowledged dispatch and all earlier receipts; an explicit later read can
  collect the same native turn again without inference. Conflicting context or
  placement refuses rather than replacing a record.
- Retained completion reads need current owner admission and matching context,
  but do not need the review session's history to survive. Repository policy,
  artifacts, proof and human approval stay with native judgment. Its admission
  and later revalidation still decide what the retained model report means.
  Nothing here grants publication or supplies human consent.

## Decisions

### Why review detaches context before awaiting admission

The caller retains its input object while admission and dispatch await other
owners. Cloning and freezing the context before the first await keeps later
caller edits from changing the reviewed evidence or its saved prompt.

### Why exact prompt acknowledgement stays with native creation

The general prompt dispatcher reports confirmed delivery as a boolean and does
not return its queued message identity. This private creation callback uses the
same SDK prompt operation and verifies the exact saved ID, without changing that
existing dispatch contract or allowing slash-command expansion.

### Why unknown dispatch never automatically resumes

A lost response can follow actual inference. Retrying would risk a second review,
so the durable attempt remains unknown and requires a later owner decision.
There is no retry or recovery loop hidden in a source read.

### Why retained source evidence is separate from judgment

Native success establishes where a report came from. The report is still model
output. The judgment owner parses it and reapplies current repository policy,
required artifacts and human approval rules.

### Why host-diff review disables every tool

The existing proof program creates detached worktrees only for the configured
command and removes them on completion. Neither its temporary directories nor
the ordinary Space workdir is an immutable repository reader for a later review.
The bounded path therefore reads only independently checked host diff evidence.
Permission denials and native transcript checks enforce that path; prompt
instructions or a one-time mutable HEAD check would not establish it.

### Why repository-context parity remains unavailable

The private local repository-content owner below supplies immutable content.
There is still no admitted independent reviewer backend that exposes it for the
entire turn. That separate admission needs actual placement and reviewer policy.
The host-diff source remains a smaller evidence scope and must not be mounted as
full production judgment. Its model report cannot grant publication or human approval.

### Private immutable repository content

`createNativeWorkReviewRepository({ candidateSource, checkouts, admission, limits? })`
is an unmounted local content port. `candidateSource.read` must be the actual
`readSealedCandidate` owner above. `checkouts` supplies the private native
`withRead` scope. `admission.readSettings` supplies current project registration;
`admission.assertCurrent(scope)` must independently admit the current exact read
grant for that source ID, root, result, association and snapshot digest. It runs
under the checkout lock and must not call a checkout or correction operation.
The sealed source is read outside that lock before and after content collection.
After the last source read, a final checkout-locked grant and identity admission
precedes delivery, so an awaited correction read cannot outlive the independent
read grant.

`capture({ sessionId, resultSha })` returns a frozen `tracked-tree` view with
`scope`, `treeSha`, `entries`, `totalBytes` and `readBlob(path): Promise<Buffer>`.
Each entry contains the exact repository `path`, Git `mode`, `objectId` and
`bytes`. Only the verified source chooses project and checkout owner. A bounded
read of the full fixed result commit verifies its object identity and derives its
tree. The whole tracked-tree listing and all blob sizes must fit before a view is
returned. Failure returns no partial or truncated repository.

The ceilings are 10,000 entries, 2 MiB of listing output, 1 MiB per blob,
16 MiB of total listed content and a 10-second Git deadline per content operation.
The private caller may lower these limits. Commit objects are limited to 64 KiB.
Gitlinks and non-UTF-8 paths refuse the whole capture explicitly. No filesystem
path is resolved from a repository selector. Symlinks remain mode-120000 blob
data, never a followed host link. Binary blobs return exact bytes, with size and
Git object identity checked before delivery.

Every blob read selects only a captured manifest member, rechecks the sealed
source, current read grant and exact checkout identity, then reads that member's
fixed object ID. Later edits and untracked files in the producer never enter the
view. Returned buffers are fresh, so modifying one cannot alter a later read.
The owner runs no checkout, index refresh, export, adoption, ledger write or
repository program. Temporary Git safety configuration uses the existing bundle
runner and its timeout, output-limit and cleanup machinery.

### Why repository content and reviewer runtime have separate admission

A content grant proves which immutable bytes may be read. It grants no model,
session, tool, shell, delegation or filesystem execution capability. Runtime
selection, reviewer independence, turn-wide tool policy and total tool-call
budgets remain with the later reviewer owner. Split placement remains unavailable
until the same private adapter establishes these content and grant guarantees
on its actual source. This local owner adds no Agent RPC or fallback path.

## Validation

`native-work-review.test.ts` and `native-work-review-candidate.test.ts` use actual native creation, the existing SDK,
permission builder, adapter persistence and judgment consumer. A controlled
native HTTP peer admits one synthetic ordinary calculator review and emits its
assistant and idle records. The test verifies the installed read-only policy at
inference and reconstructs the retained source with the native peer offline.

The independent candidate fixture uses actual adapter persistence with a
controlled sealed host snapshot. Its synthetic reviewer distinguishes the
supplied addition patch from a later mutable subtraction edit; it can read the
live edit only when the native policy allows filesystem reads. Tests also
exercise head/base/diff/source mismatch, source loss, oversize refusal and
refusal of legacy records without the new source binding.

`native-work-review-source.test.js` additionally uses the actual local correction,
checkpoint, Code In/Out and native checkout owners in the existing disposable Git
fixture. Its bounded review-source consumer reads a reconstructed sealed fix after
later mutable work differs, with unchanged ledger, checkout, export and adoption
counts. Missing, v1, incomplete, uncertain, unadopted, advanced, mismatched,
unreadable and access-lost state refuse without producing new evidence. This is
local source integration, not a production review-mode or immutable repository
reader selection.

`native-work-review-repository.test.js` uses real local checkpoint, correction,
transfer and checkout owners on disposable Git. It reads a sealed calculator,
an unchanged tracked constant, binary bytes and symlink data after later
unexported producer edits and a new untracked file. It checks exact member
selection, current read-grant loss before and after collection, project loss,
oversize refusal and unchanged primary, native and producer HEAD/index and
correction ledger. This is content evidence only, with no reviewer execution,
container isolation or production enablement claim.

The wiring suite follows the existing JavaScript integration-test convention
because its real correction and checkpoint fixture graph remains JavaScript.
The typed candidate suite checks the actual production reader's assignability
to the host-diff source contract; no fixture declarations or compiler exceptions
stand in for that check.

The synthetic candidate fixture supplies existing calculator work/proof/artifact projections through
the judgment test fixture. It executes no Git and does not prove real model quality, Docker
isolation, a hostile Space's record integrity or production authority wiring.
Those guarantees cannot be inferred from the peer's successful response.
