# Private native work correction

## Ownership

`createNativeWorkCorrection` in `native-work-correction.ts` returns the existing
callable `NativeWorkCorrectionOperation` with private `checkpoint` and
`readSealedCandidate` methods:

```ts
type NativeWorkCorrectionOperation = (sessionId: string) => Promise<{
  readonly resultSha: string;
  readonly association: {
    spaceId: string;
    source: NativeBotCheckoutSource;
  };
  readonly snapshot: CheckoutSnapshot;
}>;

checkpoint(sessionId: string, phase: 'regression' | 'fix'): Promise<{
  readonly phase: 'regression' | 'fix';
  readonly parentSha: string;
  readonly resultSha: string;
  readonly association: {
    readonly spaceId: string;
    readonly source: NativeBotCheckoutSource;
  };
}>;

readSealedCandidate(request: { sessionId: string; resultSha: string }):
  ReturnType<NativeWorkCorrectionOperation>;
```

This private server function defaults to a local repository backend and composes
the existing associated `journey.exportNativeResult`, native `adoptIsolated` and native
`inspect`. The argument selects one recorded work root. It cannot select a
project, checkout path, Space, source, result SHA, command or publication action.
The snapshot supplies a checked associated commit and diff. Its optional test
and fix SHAs are candidates only; the operation executes no repository tests.

The required `NativeWorkCorrectionAdmission.withCurrent(sessionId, operation)`
port is supplied by `work.withCorrectionAdmission`. It supplies current local
placement, Bot definition, exact stored work binding and captured placement
binding under the work owner's lock. Each invocation reads authoritative state;
session display metadata, an agent response or a public apply preview cannot
supply it. `readSettings` supplies current registered projects.

`chat-sessions.ts` composes these owners and the current host journey's private
`exportNativeResult` and `snapshotNativeCheckpoint`. `createBotsHost` exposes
the private `correctNativeWork(sessionId): ReturnType<NativeWorkCorrectionOperation>`
and `checkpointNativeWork(sessionId, phase): ReturnType<NativeWorkCheckpointOperation>`
methods. Both are absent from the public Bot runtime API and routes.
The managed Bot tool can request ordered checkpoints through the existing
private [work inbox](work-space-inbox.md), supplying only the phase from the
exact correction root in its recorded Space. Correction/adoption remains
private. Separated composition mounts the split backend only with its authenticated
Agent upstream and captured Space owner, and authors checkpoint rounds only.
Existing work and placement formats remain unchanged. Version-1 correction
records retain their original single-export behavior and recovery.
The same held admission also projects the current Bot proof configuration for
the separate private [native proof operation](native-work-proof.md); correction
continues to return candidates without executing them.

`readSealedCandidate` is a private read for bounded host-diff consumers. It does
not call correction or checkpoint and is not mounted through the host runtime,
routes or tools. A host-diff source can bind its `read` directly to this method.
It requires an existing version-2 sealed round and an already-materialized native
checkout at exactly the requested result. It returns the ledger's result and
association with the freshly verified host snapshot.

## Invariants

- Current admission requires local mode, an enabled Bot with current `pr` or
  `merge` access, a registered canonical project with the same ID/path, and the
  exact recorded work root. An auxiliary cannot operate for its root.
- The placement must be ready and captured as `native-bot-checkout` for that
  same project, Bot and root session, with the same Space and execution directory.
  Its private `sourceDirectory` must equal the resolved native checkout and
  differ from the registered primary directory.
- Before a first export, native resolution verifies filesystem identities,
  branch and topology. Admission runs again immediately before the durable export
  intent. The journey takes the same per-Space exclusive `preview` slot as
  `previewApply`, checks the current stored native source, repository and Space
  path against the private capture, then calls bounded Code Out. Transfer limits,
  quarantine, object checks and exact result promotion remain with Code Out.
  Lifecycle mutations cannot overlap export; fresh access reads remain available
  within the existing non-disruptive preview generation.
- The export receipt must match the captured native source and Space. Only the
  exact returned result SHA becomes the candidate. A SHA from a session or a
  public preview supplies no authority.
- Native adoption rechecks admission under its existing checkout lock, including
  current grants, project registration and the captured association. Native
  inspection repeats current admission around its existing checked snapshot read.
  The inspected HEAD must equal the retained candidate.
- One root has one immutable candidate for this operation. Calls are serialized
  through the existing cross-process adapter owner lock. The private version-1
  record lives under `bots/native-work-correction/`, keyed by `{ sessionId }`.
  Ordered checkpoints extend that same ledger with version 2, at the same key
  and under the same lock. There is no second candidate store or selected round.
  An existing version-1 record refuses checkpoint requests and remains unchanged.
- `exporting` is saved before contacting Code Out. A failed or lost export reply,
  invalid receipt or failed candidate write retains that state and refuses later
  exports with `BOT_NATIVE_CORRECTION_EXPORT_UNSETTLED`, `needs-you`. This also
  retains the intent after a journey busy refusal; no automatic retry infers an
  outcome from an error code. Explicit owner resolution is required. There is no
  automatic fallback or replacement.
- `candidate` stores the exact SHA and capture before adoption. A failed adoption
  or inspection retains it. Restart retries that candidate directly through
  native adoption, without ordinary resolve, placement reuse or another export.
  The native owner's separate durable adoption intent and partial-file refusal
  remain authoritative. Changed capture, access or promotion refuses and retains
  both records and all checkout files.
- The primary checkout's files and index are never materialized or modified.
  Space refs and imported objects still share the repository as Code Out defines.
  Web and Electron can inject this same local operation; hosted and Capacitor
  clients would use their server. Separated execution uses independently admitted
  checkpoint rounds. VS Code has no Bots
  backend.

### Ordered checkpoints

The private host supplies the optional
`exportCheckpoint: NativeWorkCheckpointExport` constructor port. Its
`checkpointNativeWork` entrypoint checks capability before entering the ledger.
An absent Spaces host or snapshot method refuses with
`BOT_NATIVE_CHECKPOINT_UNAVAILABLE` before checkout reads or ledger creation;
separated execution without the split backend retains `BOT_NATIVE_CORRECTION_UNAVAILABLE`.
Without the constructor port, the standalone owner also refuses before those
effects. A private caller supplies only the exact root session ID and phase.
It supplies no path, Space, source, commit, ref, round, command or publication
destination.

Before entering the ledger and immediately before snapshot dispatch, composition
uses the actual work owner's admission. Local composition then calls the existing
placement `reuse` outside that work lock; split composition uses the active
`work.captureCurrent` admission. This preserves native checkout
ownership and the placement owner's current captured project/directory/purpose,
running state, granted access, provider grant, damage/failure and manager
verification checks. No new readiness policy or placement fallback is introduced.

The owner reads the existing bounded transfer sidecar through
`createAgentSpaceTransfer.readSnapshot`, including source, directory, start-ref
and start-chain checks. Native resolution and inspection verify checkout
ownership, topology, clean files and index; initial HEAD must equal that recorded
start. The version-2 states are:

- `regression-exporting` retains capture and start before export.
- `regression` adds the verified regression SHA. It is immutable on replay.
- `fix-exporting` retains both SHAs before the second export.
- `candidate` adds the verified fix SHA. It seals this root's only round.

The regression must have exactly one parent, the captured start. The fix must
have exactly one parent, the retained regression. Both use the existing
`readRegressionFiles` candidate policy in `production-worktree-snapshot.ts`:
all old and new changed paths match the existing test-file recognition, at least
one changed test survives, and those surviving regression files remain unchanged
in the fix. Deletion-only or empty regression changes cannot qualify. These are
candidate criteria; they do not establish that a test fails or that the fix passes.

Only the port's parsed native receipt together with checked host metadata,
the actual promoted result ref, verified commit parents and shared candidate
inspection can seal a phase. Session output supplies no authority. Current
application admission is repeated after the durable intent, immediately before
calling the export port, and after export. Replays also
check current source ownership, metadata, promotion and access. The returned
checkpoint and its association/source are frozen copies.

Lost replies, invalid results, refusal after export and failed receipt writes
leave an exporting state. Every later checkpoint request refuses without taking
another snapshot. The earlier sealed regression remains recorded when the fix
is uncertain, but that round cannot advance or adopt. An intent write that fails
before rename starts no export; a receipt write that renamed successfully can
replay its retained result after reconstruction. Atomic owner storage establishes
process-crash recovery, with the same lack of power-loss guarantees as other
adapter records.

Ordinary correction refuses an incomplete checkpoint round. For a sealed round
it adopts and inspects the retained fix through the existing native checkout
owner, without calling either export port. The existing proof caller receives
that same inspected history. Interrupted adoption still resumes the retained
candidate without ordinary checkout resolution. Neither a legacy correction nor
a sealed round can be replaced automatically.

### Retained sealed-candidate reads

The read takes the same correction owner lock as checkpoint and adoption. It
reuses current local access and exact scope capture, requires a version-2
`candidate` whose result equals the requested SHA, then repeats the existing
start metadata, promoted ref, commit-parent and regression-file checks.
Native checkout inspection separately locks and verifies the already-adopted
checkout, including registration, cleanliness, index, stable HEAD and current
admission. Its head and regression/fix projection must match the sealed ledger.
The returned snapshot reads exact host Git objects, never mutable Space files.

A missing, version-1, incomplete, uncertain, changed or unreadable ledger refuses
intact. A checkout still at the start, in partial adoption, dirty or advanced past
the requested fix refuses rather than being adopted or repaired. Lost access and
changed scope also refuse. The read writes no candidate, exports nothing,
materializes no checkout and executes no repository test or reviewer. Version-1
correction and proof behavior remains unchanged.

### Repository backend

The existing constructor accepts `{ dataDir, admission, checkouts, exportResult,
exportCheckpoint? }`. It selects `createLocalNativeWorkCorrectionBackend` from
`native-work-correction-backend.ts`, retaining local-only admission and all
existing filesystem, registration, start and Git checks.

The opt-in constructor accepts `{ dataDir, backend, exportResult?,
exportCheckpoint? }`; its type excludes `admission` and `checkouts`. The backend
is a trusted private dependency, never agent input. It owns distinct current
admission for its execution placement. Supplying a backend does not change what
`local: false` means to the existing local admission, proof or work owner.

Omitting `exportResult` selects checkpoint-only correction. After current capture
and scope comparison, a fresh correction refuses with
`BOT_NATIVE_CORRECTION_UNAVAILABLE` before native resolution, export or an intent
write. Existing version-1 records refuse with that same code and stay intact;
checkpoint calls retain `BOT_NATIVE_CHECKPOINT_CONFLICT`. Incomplete and uncertain
version-2 rounds retain their existing refusals. A sealed version-2 round can
adopt its exact fix, including interrupted adoption, without ordinary resolution
or another export. Explicitly supplied ordinary export retains version-1 behavior.

`NativeWorkCorrectionBackend`, re-exported by `native-work-correction.ts`, has
only these operations:

- `captureCurrent(sessionId)` returns `NativeWorkCorrectionCapture`: registered
  canonical `project: { id, path }`, native `owner`, exact `sourceDirectory`,
  captured `spacePath` and `association: { spaceId, source }`. It rechecks the
  enabled Bot's current `pr`/`merge` grant, exact work root and ready placement
  under their existing admission locks. The ledger parses and freezes the capture.
- `resolve(capture)` verifies the existing native owner and exact captured checkout;
  it allocates nothing and returns no alternative path.
- `readStart(capture)` returns the bound transfer sidecar's checked start.
  The local implementation retains its existing `readSnapshot` operation.
- `verifyCheckpoint({ capture, startSha, regressionSha, resultSha, parentSha },
  assertCurrent)` reads source/start, current promotion, actual sole parent and
  the existing regression-file policy, then invokes the callback. It writes
  nothing, runs no repository code and returns no replacement candidate.
- `inspect(capture, assertCurrent)` returns the existing `CheckoutSnapshot` and
  invokes current admission around its checked read under the checkout lock.
- `adoptIsolated(capture & { resultSha }, assertCurrent)` adopts only that exact
  associated result with current admission under the existing adoption lock.
  Interrupted adoption resumes its retained intent without ordinary resolution.

The ledger owns the root lock, capture equality callback, schemas, phase
transitions, export intents and retained candidate. The backend owns repository
mechanics only. Every operation is selected once, with no local fallback after a
supplied backend refuses. Retained reads use only capture, resolution, checkpoint
evidence and inspection. An Agent backend must use bounded registered-project
operations on the Agent, preserving their request/reply admission checks; this
contract grants no host path reader, command, ref selection or shell capability.
`chat-sessions.ts` supplies `createSplitNativeWorkCorrectionBackend` with the
authenticated split upstream, `work.captureCurrent` and
`createAgentSnapshotReader({ upstream, dataDir, place: null })`. It creates one
ledger, omits split ordinary export and forwards the ledger's exact capture and
parent to the existing journey checkpoint port. Missing snapshot capability
refuses before ledger entry; current split admission repeats before dispatch.

### Composed transport port

```ts
type NativeWorkCheckpointExport = (request: NativeSpaceExportCapture & {
  readonly phase: 'regression' | 'fix';
  readonly parentSha: string;
}) => Promise<NativeSpaceExportResult>;
```

`NativeSpaceExportCapture` is the existing private
`{ spaceId, sourceDirectory, spacePath, source }` capture. `parentSha` comes from
the host-verified start for regression and from the ledger for fix.
`chat-sessions.ts` supplies exactly
`journey.snapshotNativeCheckpoint({ sourceDirectory, spaceId, spacePath, source,
parent: parentSha })`. The ledger owns `phase`; it does not travel to the journey.
Ordinary `exportNativeResult` is never substituted, because its snapshots can be
siblings. A checkpoint is requested before any ordinary correction/proof call
creates a version-1 record for that root.

The supplied port owns the existing journey's exclusive, non-disruptive preview
interval, current running/granted and verified Space admission, exact recorded
source/repository/path checks, and bounded snapshot, quarantine, object/history
measurement and exact result promotion. It must snapshot the full current Space
tree with the supplied single parent, retain the parent objects, and leave Space
HEAD, branch and index untouched. It returns the existing checked native
association after promotion. No general exec/shell, caller-selected ref, primary
materialization, provider or publication capability belongs to this port.

The application owner independently rechecks the host start metadata, fixed
result ref, parent and candidate policy. Those checks do not prove transfer caps
or lifecycle exclusion. Before claiming managed-runtime proof, the parent
must run the composed host in
a managed Space, prove both ordered checkpoints and current access/source
refusals, retain Space/primary files and indexes, exercise interrupted outcomes,
and consume the sealed fix through adoption and proof. The controlled local
Git/process fixture is not that managed-runtime proof. The bounded managed tool
request calls this private host composition through the native work inbox.
No public submission route, public runtime method or provider effect mounts it.
Approval and release remain blocked on that final managed-runtime proof.

## Decisions

### Why repository operations share one correction ledger

The ledger already owns uncertain exports and exact adoption recovery. Moving
repository mechanics behind an explicit backend lets another placement use that
same authority without copying phase state or weakening local admission.

### Why split composition omits ordinary export

Separated correction implements the approved immutable regression/fix round.
Making ordinary export optional only for an explicit backend keeps local
version-1 compatibility while refusing fresh or retained version-1 work before
that backend can resolve, export or adopt it. No fake export port or second
ledger is needed to consume a sealed round.

### Why retained evidence reads cannot call correction

Correction can export a candidate or resume adoption. A source reader must instead
refuse incomplete or unadopted state, so it reuses only the existing ledger checks
and verified native inspection. Requiring the requested result SHA also prevents
a later candidate or checkout from silently replacing the reviewed input.

### Why correction exports through the private journey port

The public apply preview also describes the user's apply-as-changes route.
Correction needs the private recorded native source and exact promotion receipt,
so the journey shares one bounded export implementation with that preview while
its private port checks the capture before export. Calling Code Out directly
would skip the journey's per-Space lifecycle exclusion.
The private port returns the checked native transfer receipt, so correction
consumes that typed result without a second receipt parser.

### Why the candidate precedes adoption

Ordinary native resolution refuses an outstanding adoption intent. Retaining the
exact candidate before adoption allows the existing adoption owner to resume it
with fresh admission. Re-exporting could replace the promoted result while that
intent still names the previous commit.

### Why recovery admission reads capture without resolving the checkout

Adoption and inspection invoke current application admission while holding the
native checkout lock. `readNativeCorrectionCapture` reads only the locked
placement file, so it can supply the exact ready native capture while ordinary
`reuse` would recursively resolve the checkout or refuse its adoption intent.
It grants no transport capability. The journey checks current Space state at
the first export boundary.

The correction owner lock covers a complete operation. Native checkout callbacks
take the work-session owner lock, then short work, placement and configuration
file locks. Allocation writes use that same work-session owner lock, recheck the
current project and preserve an existing identical binding. A different binding
refuses. Allocation never holds that lock while provisioning a Space or resolving
a checkout. Placement allocation retains its own owner-to-checkout order; the
capture reader never takes that placement owner lock, avoiding the inverse order
during native adoption and inspection.

### Why an uncertain export stays closed

A transfer can promote successfully before its reply or candidate write fails.
The export intent preserves that ambiguity across restart instead of assuming
failure meant no result. This operation exposes no reset or replacement command.

### Why checkpoints extend the correction ledger

The existing root key and owner lock already serialize candidate selection and
adoption recovery. Keeping version-2 phase intent and the sealed fix there prevents
ordinary correction from exporting a competing candidate. A separate checkpoint
store would require a second authority and cross-store recovery.

### Why candidate inspection is shared

Checkpoint admission and ordinary native/legacy inspection use the same
test-file and preservation calculation. A second policy could seal a round that
the proof owner cannot recognize. Transport remains responsible for bounded
transfer; checkpoint admission reads imported objects and never runs repository
tests on the host.

### Why checkpoint composition reuses placement readiness outside admission

The correction capture reader intentionally avoids native checkout resolution
under the work lock, because checkout admission takes that lock in the opposite
order. Composition reads its capture under admission, releases that lock, then
uses placement `reuse` for the established checkout and Space readiness checks.
Split composition instead calls `work.captureCurrent`, whose existing split
admission checks the current native root and Space readiness without ordinary
checkout resolution. Both paths release work ownership before transfer.
The ledger repeats current application admission before dispatch, and the
transport adapter repeats readiness before calling the exclusive journey port.
This keeps readiness with its existing owner without changing correction
recovery or adding a parallel Space policy.

## Validation

`native-work-review-source.test.js` exercises the private retained read through
the actual bounded review-source consumer. It uses the existing disposable local
Git checkpoint fixture and checks exact output plus unchanged ledger, index,
HEAD, export and adoption counts on success and refusal. It starts no reviewer
and runs no repository tests.

Run from `packages/web`:

```sh
bun run test -- server/lib/bots/native-work-correction.test.js --maxWorkers=1
bun run test -- server/lib/bots/native-work-correction.lifecycle.test.js --maxWorkers=1
bun run test -- server/lib/bots/native-work-correction.host.test.js --maxWorkers=1
bun run test -- server/lib/bots/work-sessions.correction.test.js --maxWorkers=1
bun run test -- server/lib/bots/native-work-checkpoints.test.js --maxWorkers=1
bun run test -- server/lib/bots/native-work-checkpoints.recovery.test.js --maxWorkers=1
bun run test -- server/lib/bots/native-work-checkpoints.admission.test.js --maxWorkers=1
GIT_MASTER=1 bun run test -- server/lib/bots/native-work-checkpoints.host.test.js server/lib/bots/native-work-checkpoints.host-admission.test.js --maxWorkers=1
```

The correction unit fixture uses real native work records, native placement and
checkout owners, journey export, local Code In/Out, adoption and inspection. Its
Space exec peer is an ordinary disposable local Git repository; the unit's
application admission is explicitly controlled. Cases cover exact associated
history/diff under `pr` and `merge`,
primary staged/unstaged/untracked bytes and index retention, ordinary admission
loss, preexisting project sources, wrong roots and captures, post-export access
loss, uncertain export refusal and native adoption recovery.

The lifecycle fixture holds an ordinary native export, attempts competing
lifecycle actions and a public preview, and verifies fresh access remains
readable. A real journey and manager use the memory place for lifecycle state,
with local Git for transfer. This establishes serialization, not container
isolation.

Disposable correction copies remove locked admission, the export intent and
candidate replay individually. Journey copies remove lifecycle exclusion, preview
generation, captured-repository matching and receipt association checks. Each
ordinary assertion must fail on its mutation and pass against the original owner.
The replay case
commits its first Space candidate so a later export is a valid descendant;
otherwise native ancestry refusal independently prevents its adoption.

The host fixture calls the composed `correctNativeWork` with actual work and
placement records and current registered projects and definitions. It covers
first `pr`/`merge` export/adoption, reconstructed interrupted adoption with exact
candidate replay, current access loss after export, absent and auxiliary work,
registration and scope mismatch, missing placement and project-backed source
refusal. The writer fixture covers ownership-lock exclusion, immutable binding
replay and capture reads while the placement allocation owner lock is held.
Disposable writer copies remove each new writer protection and require those
assertions to fail, then pass with the original owner.

These correction fixtures establish private owner composition and local Git
behavior. They do not establish a public approval entrypoint, live Space
isolation, model execution, provider behavior or publication.

The checkpoint suites use benign calculator edits in ordinary disposable Git
repositories. Their injected peer creates explicit-parent commits with a
temporary index and imports them through bounded Code Out. They cover ordered
linkage, test-only admission and preservation, concurrent/reconstructed replay,
uncertain writes/replies, current work admission and source revalidation,
version-1 coexistence and interrupted native adoption. Disposable owner copies
remove explicit-parent verification, shared regression policy and durable intent
and dispatch admission separately; the corresponding ordinary assertions must fail.
The ordered calculator case also supplies the local backend explicitly, rebuilds
the owner between calls and reads the adopted sealed result without rewriting
its ledger. The parent and regression-policy mutations target their extracted
backend owner; the ledger mutations retain their original authority.

The composed checkpoint host fixture uses the actual work/placement admission,
journey, local Code In/Out, correction ledger, native adoption/inspection and
existing proof executor. Ordinary file edits produce the regression and fix;
the fixture authors no commits for either phase. The configured calculator test
observes the retained regression returning 1 with exit 1 and its exact fix
returning 5 with exit 0. Later Space edits are preserved and cannot replace that
fix. Space HEAD, branch, staged index and working bytes, and primary files/index
remain unchanged by checkpointing and proof. The controlled exec peer maps only
the captured Space/directory to disposable local Git.

The host admission suite covers missing or auxiliary roots, current read-only
access, changed work/checkout/Space mappings, unavailable snapshot capability,
lost Space access/provider grants, stopped or unverified Spaces and the existing
remote-machine refusal. It checks that these attempts create no Space snapshot
or host result/checkpoint refs, preserve native checkout HEAD/index, and preserve
primary and Space working bytes and indexes.
Missing host/capability and separated composition create no correction ledger.
A lost checkpoint reply after actual promotion remains unsettled across host
reconstruction and cannot start another snapshot or ordinary correction.
The existing correction and proof host suites retain version-1 export, adoption
recovery and configured proof coverage.

These composed-host checks establish local ownership and executed calculator
red/green evidence only. The coordinating parent owns combined type-check and
Docker validation, including managed Space lifecycle/access/source refusals and
interrupted outcomes. No live provider, account, external write, mounted
approval flow, judgment or publication is exercised here.

`native-work-checkpoints.split-host.test.js` uses the actual composed split
host, authenticated Agent native/transfer owners, existing journey and controlled
local Space exec fixture. It covers fresh correction refusal followed by a
successful checkpoint round, exact sealed adoption after an interrupted native
write, missing checkpoint capability, uncertain export and revoked/restored
settled inbox replay without another evidence read or snapshot.
`native-work-correction-split.test.js` also retains explicit version-1 export
compatibility and checks that checkpoint-only reconstruction preserves both
version-1 states. Disposable ledger mutations remove the fresh and retained-v1
guards; the corresponding refusal assertions must fail.
