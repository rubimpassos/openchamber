# Private native render artifacts

## Ownership

`native-artifacts-contract.ts` encodes captured HTML/OpenUI data and parses its
native manifest. `createNativeArtifacts({ dataDir, admission, fsImpl? })` owns
validated attachment, retained reads and the judgment presentation. It uses the
same payload validator and locked blob/catalog implementation as legacy artifacts.
`native-artifacts-transport.ts` owns the private fixed-render pull/chunk service
and collector, using the shared artifact transport codecs and reply bounds.
Its data-only service reads the child's existing durable capture. The private
Space route and fixed-scope authenticated host client live in
`native-artifacts-space.ts`.
`createNativeArtifactRenderReader({ resolveSource })` in
`native-artifacts-source.ts` supplies the concrete `readVerifiedRender` port
through the actual OpenCode SDK.
The concrete fixed-round host admission port and its durable origin records are
documented in [native-artifacts-authority.md](native-artifacts-authority.md).
`createNativeArtifactCapture` in `native-artifacts-capture.ts` records bytes
beside the renderer. The internal render action, control service and page control
accept it through the optional `nativeArtifacts` dependency. `host-child.ts`
constructs its receipt-based execution adapter; the parent runtime mount remains
separate.
The legacy `BotArtifactBinding`, manifest, IDs, digests and item catalogs retain
their serialized shape. Existing records need no conversion.

This increment supports a privately recorded native work root with an exact
`native-bot-checkout` source and Space association. It creates no item or stage.
The private exports and new persisted catalog are the affected contracts. No
tool, page owner or UI consumer is added. The authenticated host retained read
and its separate read admission are documented in
[native-artifacts-host.md](native-artifacts-host.md). Web, Electron, hosted
mobile and Capacitor share this server contract; VS Code has no Bots backend.

## Invariants

- A binding names the project, Bot, root session, execution directory, Space,
  exact native checkout source and `producingScope`. The scope is an opaque
  SHA-256 fingerprint supplied by the private producing-round owner. The
  attachment adapter does not infer a round from timestamps or current discovery.
- Every origin requires authenticated `sessionId`, `messageId` and `callId`.
  `NativeArtifactAdmission.readVerifiedRender(origin)` must read that exact native
  `openchamber_render` call through its recorded backend and return its retained
  input, origin, creation time and producing binding. Failed or unavailable source
  reads throw. Metadata markers, model descriptions and a snapshot supplied by the
  producer cannot implement this port.
- `resolveSource(origin)` must authorize the authenticated caller/render through
  private records before returning the recorded binding and its Space backend
  `{ baseUrl, fetchImpl }`. There is no default fetch or metadata-based routing.
  The reader checks the root before issuing exactly
  `session.message.get({ sessionID, messageID })`, with the captured directory.
  The SDK message has no session ID field; the exact scoped SDK request supplies
  that association. Responses are bounded to 2 MiB before JSON decoding and use
  a 15-second request signal.
- The exact assistant message must contain one matching `openchamber_render`
  call. Finalized running input is sufficient to establish source input, with
  no completion claim. A completed call additionally requires its actual
  successful `render.page` result content, matching title/interaction and any
  supplied artifact reference. Tool metadata alone grants nothing. Streaming
  input is incomplete; an errored call cannot establish a successful new source.
  Missing, replaced or unreadable source records fail instead of becoming empty.
- The reader reproduces managed-tool argument flattening, explicit-parameter
  precedence, single-action JSON revival and exact boolean-string normalization.
  The live renderer and reader share `normalizeRenderPageInput`, including raw
  body preservation, title derivation and limits. Page recovery retains its own
  unchanged question projection and wait eligibility.
- `NativeArtifactAdmission.withCurrent(sessionId, operation)` supplies detached
  current Bot configuration and the exact binding under private work authority,
  held through the operation. Its owner verifies project registration, work-root
  role, source association, placement and producing scope. This adapter additionally
  checks root/Bot identity, Bot enablement and an own project grant. Judgment still
  requires its existing `pr` or `merge` grant.
- `captureNativeArtifact(render, assets?)` is a pure encoder of already captured
  data. Its `{ manifest, bytes, publication: 'captured' }` result is neither durable
  execution capture nor attached evidence. It performs no path read. Assets are
  bounded data; execution-side discovery and frozen-image inspection remain the
  capture runtime's responsibility.
- `createNativeArtifactCapture({ dataDir, execution, admission, onCaptured,
  fsImpl? })` is constructed in the recording execution runtime. `execution`
  captures its Space ID and directory or reads the current canonical execution.
  `admission` supplies either the existing held host authority or a narrow
  `receipt(origin, signal)` data port. The receipt port never implements
  `withCurrent` or fabricates a Bot definition. An explicit `artifactFor` requires the
  authenticated tool context's session/message/call IDs, exact SDK input and
  privately admitted producing scope before any asset read. The local execution
  address and context directory must match that binding. Plain pages return no
  capture and keep their existing answer behavior.
- Native capture compares the live normalized body/title/category/requirement and
  interaction against the complete host-issued receipt from the verified SDK
  source. It keeps the call creation time,
  origin and exact input digest, reuses `captureArtifactImages` in execution,
  and saves through the existing snapshot store under the native capture key.
  Identical replay reuses durable bytes even when the original images disappear.
- `onCaptured(manifest)` runs after the durable write and outside private work
  authority, so an owner notification or collection can acquire that authority.
  A failed write or notification fails the render without a successful capture
  reference. A notification failure can leave a durable snapshot for recovery;
  it grants no owner attachment. No new wait, answer receipt or cleanup owner
  exists here.
- `RenderPageDependencies.nativeArtifacts` applies only to a privately admitted
  `nativeBot` render. The legacy capture/progress callback retains its own type
  and behavior. A native successful result adds the native `artifact` reference
  only after durable capture; its publication stays `captured` even when a
  separate owner has collected it. Without the injected dependency, the existing
  native live-page path remains unchanged.
- `createNativeArtifactService({ scope, capture, admission, assertAuthenticated })`
  serves one exact retained render. Every request first invokes the mandatory
  authenticated-transport callback, then checks the full bound root, origin,
  directory, Space, source and producing scope. It verifies the recorded native
  source and current grants/requirement before each manifest or chunk read.
  The callback belongs to trusted transport composition, never request data.
- `createNativeArtifactDataService({ capture })` serves only already-recorded
  data. Each request selects one exact native binding and origin, derives the
  opaque capture key and ID, and compares the complete durable manifest against
  that selector before reading chunks. It takes no grant, SDK, Bot definition or
  host callback. A missing manifest is a refusal, never an empty catalog.
- The child mounts `POST /api/openchamber/bots/artifacts/native/pull` and
  `/chunk` after its existing API authentication gate. The existing Space
  dispatcher refuses only this native path family for forwarded client requests;
  the legacy artifact family keeps its classification and schema. Internal
  authenticated `requestInside` reads remain available. The routes refuse
  queries, other operations, nonzero pull offsets and oversized input. Each
  request receives the existing 30-second deadline and connection cancellation;
  native child stop aborts and drains capture and data reads together.
- Its capture port uses the existing snapshot store's `manifest` and `chunk`
  operations. Durable captured catalogs use
  `['native-render', sessionId, producingScope, messageId, callId]` in the
  execution-owned capture directory. The port receives an opaque catalog key
  and artifact ID, never a host path. This module neither starts capture nor
  supplies a default execution directory or source/current authority.
- `createNativeArtifactTransport({ request })` uses the same pull/chunk codec
  machinery as the legacy transport. Requests remain at most 16 KiB, replies
  at most 2 MiB, chunks at most 256 KiB and payloads at most 40 MiB. Each request
  receives the existing 30-second cancellation signal. These replies fit inside
  the existing Space adapter's 8 MiB response bound.
- `createNativeArtifactSpaceTransport({ host, scope, admission })` captures a
  host-owned exact binding/origin and derives its destination from that binding's
  Space ID. Every pull or chunk checks this fixed scope and real current host
  admission before using the existing authenticated `requestInside` transport.
  It rejects requests above 16 KiB and reads at most 2 MiB before JSON decoding.
  The request and response reader retain cancellation and the 30-second deadline.
  Session renewal stays with the dispatcher for these idempotent reads; the
  client adds no retry owner, host path or destination selector.
- `collectNativeArtifact({ scope, transport, admission, artifacts, signal? })`
  admits the exact source/current scope before pulling one manifest. It checks
  every chunk ID, payload digest, offset and length, reconstructs bounded bytes
  and calls the existing validated `attach`. Attachment repeats source/current
  admission after transfer. No bytes acquire owner authority while transfer is
  incomplete, canceled or refused. Earlier attached artifacts remain valid;
  an explicit retry starts from the same durable capture with no automatic
  retry or new resume ledger.
- `attach(authenticatedOrigin, captured)` copies incoming bytes, parses and
  validates the snapshot, reads the independent source proof, then compares its
  binding, origin, creation time and input digest. Under current work authority
  it requires that same producing scope and a currently configured requirement.
  Only successful store attachment returns `publication: 'attached'`. No caller
  assertion of capture or publication bypasses these checks.
- Native pages require `requirement`, the future `artifactFor` mapping. Their
  immutable interaction intent is `none` or `awaitAnswer`. No answer is copied
  into the artifact, no wait is created, and native file, share and deferred-answer
  authority are absent.
- Catalogs use `['native-work', projectId, botId, sessionId]` under
  `<dataDir>/bots/artifacts`. They never use an item catalog key. Version-1 page
  payloads, stable session/call IDs, exact input/payload digests and shared storage
  bounds remain in force. Catalogs permit at most 4,096 entries and 4 MiB;
  payloads remain at most 40 MiB. Capacity refuses and never evicts.
- Blobs precede atomic catalog attachment. A failed attachment preserves earlier
  records and can leave an unreferenced immutable blob. An explicit identical retry
  completes attachment. Changed content at the same ID refuses. No cleanup,
  rotation, automatic retry or lifecycle owner is added.
- `read(sessionId, artifactId)` requires current private scope and project access
  but reads only owner-retained bytes. The original message, files and producing
  round need not still exist. Earlier rounds remain readable. Failed or malformed
  catalog/payload reads throw and preserve stored evidence.
- `presented(sessionId)` validates retained payloads and returns only configured
  requirements whose full binding matches the current producing scope. Its
  `NativeWorkJudgmentArtifact` entries contain immutable artifact ID, payload
  digest, requirement, title, creation time and the first 20,000 body characters.
  Missing requirements produce partial evidence; `createNativeWorkJudgment`
  remains the completeness owner and refuses a missing requirement. Read failure
  never becomes an empty successful projection.

## Decisions

### Why the native schema is separate from the mounted legacy transport

The mounted transport requires item/stage or conversation bindings. Sharing its
manifest union would change mounted consumers without supplying native admission.
The private native service instead shares the parameterized pull codec, chunk
reply schema, timeout and bounded reply serializer. The snapshot store shares
atomic writes, bounds and blobs through its schema/validator parameters.

### Why source verification precedes current attachment authority

Source reads may require another owner or backend. They finish before the private
work lock is acquired; attachment then compares the recorded producing binding
against current authority and holds that authority through the catalog write.
The source port returns immutable recorded input, never a mutable current-round
label for a late capture.

### Why child data reads do not carry host admission callbacks

The child owns immutable captured bytes and cannot implement the host's current
grant authority. Its private route therefore matches recorded data only; the
fixed-scope host client checks current admission before each transfer request,
and existing owner attachment repeats source and current checks after transfer.
Retained data can still be served after SDK history disappears without inventing
a child grant or giving that data attachment authority.

### Why old rounds remain outside the current presentation

A work chat spans several producing rounds. Catalog retention is rooted at the
session while judgment selection compares the exact current producing binding.
Historical reads therefore keep old bytes without allowing old evidence to
satisfy a new producing round.

### Why native capture uses the recorded call creation time

`tool.time.created` is present in both running and completed SDK records.
Using it as `createdAt` preserves one immutable manifest across completion;
using the wall clock at each verification would conflict on every retry.

### Why the reader checks actual completed content

Progress metadata can describe a running capture and survives interruption.
The completed tool content establishes whether the corresponding render action
returned successfully. Neither a rendered answer nor a retained reference alone
proves that result or authorizes a human decision.

## Capture startup

The producing-scope owner must supply a detached immutable binding for this exact
root, Space and round and its authenticated SDK backend through `resolveSource`.
It must retain that association independently of session display metadata.
Wait until the tool has finalized running input, call the reader with the
authenticated session/message/call IDs, and pass its returned render record to
`captureNativeArtifact`. In particular, retain its `createdAt`; do not replace it
with `Date.now()`. Freeze assets in the execution runtime and save the resulting
bytes before notifying or serving collection. The recording constructor now
performs those steps when injected as `nativeArtifacts`; its manifest/chunk ports
feed the existing private native service directly.

The SDK wire supplies finalized input and `time.created` while running, so no
additional OpenCode field is required for this step. Streaming input is a partial
string and is refused explicitly. Post-error or post-deletion source admission
would need independently retained capture-time source evidence; this reader
does not manufacture that evidence or revive a historical wait. Already attached
body reads remain independent of the source message.

## Mounting boundary

`artifacts-execution.ts` and the mounted `createBotArtifactService` remain
legacy-only. `host-child.ts` mounts the native data route beside those legacy
routes. Its `nativeArtifacts.request` uses the same durable capture and shutdown
as managed authoring. `createNativeArtifactSpaceTransport` supplies the concrete
fixed-root pull/chunk client over the existing authenticated Space connection.
The authenticated host read returns only already attached bytes; no client
capture route, discovery endpoint or general execution channel exists.
The direct internal mount is `createPageControl({ nativeArtifacts, ... })` or the
matching `createRenderPageAction` dependency. `createOpenChamberControlService`
forwards that optional dependency to its existing page owner; `runtime.ts`
must still inject `child.nativeArtifacts`.

The child work marker in `host-child.ts` only enables live page routing; it
cannot supply native capture authority. `native-artifacts-child.ts` sends exact
session/message/call identity through the existing private `work.artifact-origin`
inbox. `createNativeArtifactOriginAuthority` owns durable host admission for the
captured native work root's fixed scope, including split main association.
The child checks its metadata-only
receipt against the live normalized body and current execution before writing
bytes. It never treats the receipt as final current-grant or attachment authority.
The parent still owns the host collection wake and recovery mounts, as detailed
in [native-artifacts-authority.md](native-artifacts-authority.md).

The constructor's `onCaptured` must reach that owner's collection trigger.
Recovery, shutdown/draining and retained reads must also be composed before
enabling required-artifact rendering publicly. The host must never read a source
path from a Space response.

Judgment composition must gather this projection outside an already-held private
work lock, then compare it with that owner's current producing scope before
supplying `withCurrent.artifacts`. Calling this adapter recursively from inside
the same work lock is unsupported. The independent verified review result remains
mandatory; an artifact projection grants no execution or publication capability.

## Validation

`native-artifacts.test.ts` exercises the actual payload encoder, shared store,
legacy capture/archive owners and private attachment adapter against disposable
filesystem records. Its source port reads independently retained native render
inputs keyed by all three origin IDs. It covers reconstruction, missing source
data, bounded presentation, current grants/requirements/rounds, source agreement,
immutable replay, failed atomic attachment and legacy byte compatibility.
`native-artifacts.storage.test.ts` covers incomplete payloads and malformed,
unsupported or oversized catalogs, preserving earlier attachments and disk bytes.
`native-artifacts-transport.test.ts` drives authenticated in-process request
callbacks over real durable captured manifests and chunks. It checks source
cleanup, exact associations, shared byte bounds, interruption/reconstruction/retry,
stale or incomplete replies, grant loss during transfer and a round change before
attachment. It opens no network listener and supplies no real Space authentication.
`native-artifacts-source.test.ts` runs the actual SDK against controlled wire
responses for exact reads, normalization, running/completed linkage, unavailable
or mismatched sources and response bounds. `native-artifacts-source.collection.test.ts`
uses that reader for real durable capture/transfer/attachment and judgment
presentation, including source replacement and disappearance. These fixtures
return SDK messages rather than pre-built render evidence.
`native-artifacts-capture.test.ts` drives the actual managed callback and page
control through the SDK wire reader, execution-side HTML/OpenUI image capture,
durable native store, bounded service/collector and retained owner read. It
collects while the existing page waits, settles that same wait, checks the
canonical answer projection, then collects after settlement and reconstructs
retained bytes after source images disappear. It also covers plain pages,
scope/execution/storage refusal, capture replay and notification failure with a
durable but unattached snapshot. A failed completed render still requires
independent capture-time source evidence before later owner attachment. The
fixture uses a private work lock and supplies no legacy item binding.
The parent owns combined checks and later runtime mounting; these tests establish
no live Space, provider or page-answer behavior.

`native-artifacts-space.test.js` uses the actual managed calculator capture,
host origin/current authority, `createUiAuth`, authenticated dispatcher and real
loopback child routes. It compares multi-chunk bytes before actual host attachment
and answers the same ordinary page. Fixed-policy assertions cover the exact
native exclusion and unchanged legacy classification. The suite also exercises
authentication, exact selectors, request/chunk bounds, retained source cleanup,
host grant loss, cached-session renewal, in-flight cancellation and child stop.
This is controlled HTTP evidence;
the parent owns real Space and combined runtime validation.
