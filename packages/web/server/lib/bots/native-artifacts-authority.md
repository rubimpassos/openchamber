# Native artifact origin authority

## Ownership

`createNativeArtifactOriginAuthority({ dataDir, sessionId, work, placement,
readBot, admitMainSession? })` is a private host owner for one captured native
work root, either standalone or split. Its
`sessionId` comes from the host's recorded work binding, never a request-selected
root. It exposes:

```ts
admit(origin: NativeArtifactOrigin): Promise<NativeArtifactRender>;
admission: NativeArtifactAdmission;
readAdmission: Pick<NativeArtifactAdmission, 'withCurrent'>;
readOrigins(spaceId: string): Promise<readonly NativeArtifactOrigin[]>;
```

`admit` confirms a new exact session/message/call through the actual SDK before
retaining source admission. `admission.readVerifiedRender` requires that retained
admission, while `admission.withCurrent` reuses the actual work owner's held
artifact scope. The complete current Bot definition comes from `readBot`.
No marker, caller directory, model description or tool result assigns scope.
`readOrigins` checks current authority and the recorded Space before returning
only detached already admitted identities, including when the catalog is empty.
It does not require every origin's requirement to remain configured; collection
checks those individually so one unavailable origin cannot block other evidence.

The adapter consumes `work.withArtifactReadAdmission` and `placement.reuse`.
The held artifact scope exposes `assertOriginAuthor` for new origin admission.
For a split root that assertion checks the existing current-main mapping and
registered work/setup projects. `admitMainSession` is the existing split owner's
acknowledged live-main admission; its session ID and creation identity must match
the placement's private main capture before and after source confirmation.
Its separate `readAdmission` consumes only the durable scope. It accepts a
current project reader after a downgrade without exposing source authority.
It neither runs correction/checkpoints nor copies their ledger or readiness
policy. The recording runtime still owns assets and durable artifact bytes;
the artifact owner still validates attachment and supplies judgment presence.
The authenticated retained route is owned by
[the native artifact host](native-artifacts-host.md). No tool or UI mount is added.
Web, Electron, hosted mobile and
Capacitor retain their existing server behavior. VS Code has no Bots backend.

## Invariants

- Current admission uses the actual work/placement records, registered
  project, captured native work root and current enabled Bot with its own `pr` or
  `merge` grant. Full current artifact requirements are read again. An auxiliary,
  absent root, moved project or revoked grant cannot supply origin admission.
- This supports the correction owner's existing one-round-per-root contract.
  `native-work-correction.ts` keys both version-1 candidates and version-2 ordered
  checkpoints by `{ sessionId }`, refuses competing histories and exposes no
  reset or replacement. The fixed producing scope fingerprints that owner key,
  original creator/main association, captured native source, native checkout
  directory, Space, execution directory and provider. No timestamp, model text,
  current HEAD, checkpoint phase or caller-supplied round is used. A split root
  has its own fixed work scope, including the exact captured main request; it
  neither claims to be local nor acquires correction/checkpoint authority.
- The first confirmed origin anchors that root's binding. Every subsequent
  current projection compares against it. Changed private capture refuses;
  it cannot silently create another round or move an old origin. Supporting
  another correction round would require a new authoritative round contract.
- A new origin is checked through the recorded `placement.reuse` backend outside
  the work lock. The existing native checkout resolution, Space readiness, access,
  selected-provider grant and manager verification remain with placement.
  Its captured Space/directory/source must still match the private work capture.
  There is no host OpenCode fallback.
- Before the exact message read, the SDK session must name the recorded root
  and directory, have no parent and remain unarchived. The existing bounded
  native source reader then confirms the unique `openchamber_render` call,
  normalized input and any completed result linkage.
- Admission repeats current work/binding/requirement checks before persistence.
  Source confirmation precedes asset or payload capture. The managed sender
  cannot obtain a different root through model parameters.
- Version-1 catalogs live under `<dataDir>/bots/native-artifact-origins/`,
  keyed by `{ sessionId }`, through the existing locked atomic adapter store.
  They retain the anchored binding and up to 4,096 canonical render-source records
  with checked input digests and complete source-record digests covering origin
  and call time, at most 4 MiB serialized. They contain no assets,
  payload blobs, answer state, backend URL, credential or function.
  Existing item/artifact/work/placement formats require no conversion.
- Each origin is admitted once under the root's owner lock. Identical concurrent
  or reconstructed admission returns the retained source without another SDK
  read or rewrite. Replacing or deleting a later SDK message cannot relabel the
  confirmed input. Callers receive newly parsed source data, not shared mutable
  catalog objects.
- Source reads and attachment always recheck current private work scope, authoring
  grant and requirement. Retained body reads recheck work scope and the current
  own project grant, including `read`, without requiring the old artifact
  requirement to remain configured. Retained source admission alone is not artifact presence or
  completeness. Only validated payload attachment contributes presentation.
  A previous admission can establish capture-time source after a notification
  failure or source disappearance; it grants neither completion nor approval.
- Author admission requires the current acknowledged split main. Collection of
  an already admitted origin instead rechecks its anchored durable association
  and current `pr`/`merge` work-project grant without executing the main. Retained
  read admission checks the work-project grant independently, including `read`.
  Neither operation needs a live main after archival or shutdown.
- Failed source reads, invalid SDK roots, stale captures, malformed catalogs,
  capacity refusal and failed writes preserve earlier records. No retry timer,
  eviction, deletion or replacement owner is introduced.

## Decisions

### Why the correction root supplies the fixed round

The existing correction ledger has one immutable candidate per root, with ordered
checkpoint phases inside that same round. A separate round counter or mirrored
checkpoint ledger could disagree with it. The root and its immutable captured
source therefore identify the round even before its first checkpoint; this
adapter creates no correction ledger as an admission side effect.

### Why source input is retained independently of payload

SDK input can disappear or the tool can fail after durable capture but before
notification. Retaining the host-confirmed input before those effects establishes
its original scope and digest without trusting a later child claim. Payload and
asset retention remain in the existing artifact store.

### Why placement reuse stays outside held work authority

Reuse resolves native checkout ownership and can acquire checkout locks whose
admission callback takes the work lock. Source admission releases work authority
before reuse and SDK reads, then rechecks it before committing the origin.
Origin catalog commits and current projections take work authority followed by
short origin-file locks; they never invoke reuse inside that interval.

### Why current-main admission belongs to new origin authoring

An unacknowledged, archived or superseded main cannot authorize a new split
origin. Once that origin is recorded, the immutable association and current
work-project grant authorize collection without reopening the agent main.
Requiring live main admission for every chunk would prevent an admitted
transfer from draining when the split owner stops. Retained reads use only
durable work/placement/origin records and attached bytes.

## Remaining sender and receiver

The host receiver is this fixed-root owner's `admit(origin)`, reached through
the work Space inbox's `work.artifact-origin` operation: the managed sender
posts its own exact session, call and message identity over the child's
recorded-Space channel, and the work owner's pull admits it through this
authority and settles the exact metadata receipt (binding, origin, requirement,
input digest; no body, bounded for the settlement envelope). A replayed
settlement re-enters this authority, so a lost delivery returns the same
receipt and changed current admission refuses before the replay.

`host-child.ts` constructs `nativeArtifacts` beside its existing legacy capture.
`native-artifacts-child.ts` sends the managed render's exact origin through that
inbox and parses the bounded receipt. Capture rebuilds the normalized live input
and compares the entire receipt, including its digest, before reading assets.
The child also rereads its canonical execution session, directory and Space
before capture and after freezing assets. It writes immutable capture bytes and
emits the existing `botArtifactCaptured` hint. Its stop cancels pending admission
waits and drains capture; ordinary pages never enter this inbox.

The receipt is capture data, not a child implementation of `withCurrent`.
It records the host's admission at that instant and supplies neither a current
Bot definition nor final attachment authority. The existing immutable per-call
settlement supplies identical replay; the host must recheck current work scope,
grant and requirement when collecting and attaching.

The parent still owns the `runtime.ts` injection of `child.nativeArtifacts`
into the existing control service. That service forwards the optional dependency
to its existing page owner. The child now serves its durable capture through
`POST /api/openchamber/bots/artifacts/native/{pull,chunk}`, behind its existing
authentication and the exact native-only dispatcher exclusion. Its data service
has no host callbacks. The legacy artifact routes retain their own manifest.

`createNativeArtifactSpaceTransport({ host, scope, admission })` uses the recorded
Space connection and exact admitted binding/origin, with 16 KiB requests,
2 MiB replies, 256 KiB chunks, 40 MiB payloads and 30-second request bounds.
The host client checks this authority before each request; existing collection
and attachment still recheck authoritative source and current scope.

The [native artifact host](native-artifacts-host.md) resolves
`botArtifactCaptured` only as a bounded hint, selects the recorded work root and
Space and invokes the private collection owner over admitted exact origins.
Startup and Space reconnect recover those durable origins independently of legacy
artifact recovery. Host stop drains admitted transfers before transport teardown.
No host operation reads a path the child supplied, and no successful render claims
host retention. Runtime capture injection and UI remain outside this mount.

## Validation

`native-artifacts-authority.test.ts` uses actual work allocation/persistence,
placement records, current Bot configuration, correction admission, bounded Space
fetch and the real SDK against controlled wire responses. A controlled checkout
owner and Space peer supply those external boundaries without Git, providers or
containers. The vertical cases run managed render, native capture, existing
answer settlement, restart reconstruction, bounded collection and retained reads
through this authority, including notification failure and deleted source input.
Other cases cover immutable origin replay, current grants/requirements, changed
private placement, canonical root checks, auxiliary refusal and unavailable source.
These tests establish no checkout topology, live Space isolation or public mount.

`native-artifacts-child.tool.test.js` uses the same controlled host/Space fixture
and real loopback inbox with the managed render callback, child capture and actual
control service. Static HTML/OpenUI calculator evidence is captured before the
existing HTTP answer route settles the same page. It covers receipt/source
disagreement, changed execution scope, plain pages, immutable replay, cancellation
and child stop, including a held post-write notification. A native requirement
also refuses when only the legacy capture backend is mounted. No account,
provider, Git operation or container is involved.

`native-artifacts-split.test.js` uses the actual acknowledged split owner and
captured work-create flow, a controlled native-checkout service, real SDK wire
reads and authenticated child routes. It covers `pr`/`merge` capture and exact
attachment, current-main/project refusals, the held work lock, read-tier access
after archive and source removal, and transfer drain after split stop. It performs
no Git operation and makes no live Space or provider claim.
