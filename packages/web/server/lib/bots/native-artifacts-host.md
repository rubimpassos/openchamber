# Native artifact host

## Ownership

`chat-sessions.ts` constructs `createNativeArtifactHost` for standalone execution
and for a configured split owner, with the existing Space placement owner.
Both origin admission and host collection
use the same `artifactAuthority(sessionId)` factory over the actual private work,
placement and current Bot readers.

The host composes the existing fixed-root collection owner with
`createNativeArtifactSpaceTransport({ host, scope, admission })`. The transport
owns authenticated bounded captured reads. This module owns selection of private
roots, finite recovery, in-flight collection tracking and shutdown read admission.
The existing host route mount adds the authenticated retained read described
below. Split work uses this same collector and child transport.

Web, Electron, hosted mobile and Capacitor share this server behavior.
VS Code has no Bots backend. Separated execution without a configured split
owner remains unavailable. [Correction](native-work-correction.md) and
[proof](native-work-proof.md) use separate admission in each mode.

## Invariants

- `host-events.ts` accepts a native wake only from `session.updated`, with a
  bounded artifact ID and session ID. The subscription's trusted `spaceId`
  supplies the address context. Payload labels never supply a Space or URL.
- Native routing occurs before the legacy session-index early return. Each wake
  reads only its requested private work record and requires the exact recorded
  work root and Space. Unknown, auxiliary and foreign-Space records select nothing.
  The existing origin authority then chooses already admitted exact origins.
- No native record read runs for ordinary streaming deltas or unrelated metadata.
  A native wake never changes the legacy tracked-session checks, token accounting,
  tool forwarding or phase order. Legacy collection/recovery remains mounted.
- Startup and reconnect observe native recovery independently of legacy recovery.
  One unavailable origin or root is reported through the existing host logger,
  while unrelated roots continue and legacy host startup remains available.
  A missing child capture never becomes an attachment or an empty success.
- Recovery reads only existing private work records, filters to captured Space roots
  and, for Space reconnect, to that exact recorded Space. It performs a finite pass
  over each root's admitted origin catalog. It makes no SDK history scan, retry,
  poll or new subscription.
- New wakes use the normal host readiness gate. During shutdown, only an already
  admitted collection/recovery call retains asynchronous read admission through
  its own promise. This permits the existing work owner's readiness checks to
  finish after `stopping` closes new work. All held work, current Bot/project
  access, requirement, producing binding and captured transport checks still run.
- The read admission context is private to collection/recovery. Ordinary dispatch,
   origin admission and retained reads keep their normal readiness gate. It grants
   no session mutation, execution, checkpoint or publication operation.
- Retained host reads use `work.withArtifactReadAdmission`, held through the
  attached catalog and payload read. This shares the existing work owner lock,
  exact root and registered project checks with correction admission.
  It accepts a current enabled Bot's own `read`, `pr` or `merge` project grant.
  Authoring and collection require `pr` or `merge` and current admission from
  the owner of the captured correction work.
- The reader verifies durable native placement and the anchored producing
  association, then selects the exact already attached artifact in the native
  project/Bot/root catalog. It never calls placement reuse, Space transport,
  the SDK, capture or collection. Missing live Space, checkout files, messages
  and child captures do not prevent the read. Missing attachment, wrong durable
  association and revoked access refuse. Split retained reads need no current
  main, live Space, agent request or local execution assumption.
- Stop first closes host admission, preserves existing cancellation and producer
  stop ordering, drains observed work, flushes native transfers, then retains the
  existing session stop and legacy artifact flush. The outer runtime must keep
  Space transports alive until `botsHost.stop()` settles. Startup rechecks
  `stopping` after legacy session restoration and admits no recovery if stop began
  during that restoration.
- The host adds no persisted format. Origin admission, child snapshots, immutable
  retained bytes and legacy catalogs retain their existing formats and failure
  behavior. No migration or conversion is needed.

## Decisions

### Why native recovery is observed independently

Origin admission precedes capture, so an admitted origin may legitimately have no
bytes after an interrupted render. Awaiting recovery as a host startup precondition
would make unrelated legacy work unavailable. The existing observed-work error
path reports that refusal without turning it into successful empty recovery.

### Why read admission is scoped to the asynchronous collection

The existing work owner checks readiness again during each authority operation.
Closing new work at stop must still let admitted transfers finish those reads
before transport teardown. A global readiness exception would admit new dispatch
during shutdown; a private asynchronous context confines the exception to the
finite already admitted read operation.

### Why retained reads have separate admission

Downgrading a Bot from `pr` to `read` preserves access to attached evidence.
Using correction admission would refuse that read; relaxing correction admission
would grant authoring authority. The held read port exposes only current durable
scope and configuration and cannot start execution.

## Runtime and display follow-up

`createBotsHost` supplies its `nativeArtifacts` owner to
`host-events.ts` and `host-lifecycle.ts`. `botsHost.reconnect(spaceId)` keeps
legacy recovery and adds native recovery with the same captured context.

`packages/web/server/runtime.ts` supplies the child owner to the existing
`createOpenChamberControlService` construction beside its `artifacts` dependency:

```ts
nativeArtifacts: botChildServer?.nativeArtifacts ?? null,
```

Its existing control service forwards that dependency to page control. The watcher already forwards trusted
`spaceId` to `botsHost.processPayload` and sends Space reconnect to
`botsHost.reconnect(spaceId)`; no new event subscription is required. Child routes
and their authentication remain transport-worker owned.

`botsHost.nativeArtifacts?.read(sessionId, artifactId)` uses the separate retained
read authority and preserves its private `{ manifest, payload, bytes }` result.
`host-artifacts.ts` mounts `registerNativeArtifactReadRoutes` beside the unchanged
legacy routes, after the runtime's existing API authentication and before the
generic proxy:

```text
GET /api/bots/work/:sessionId/artifacts/:artifactId
```

The path accepts one bounded private root ID and one opaque artifact ID.
Queries are refused; the request supplies no project, placement, path or capability
selector. Clients address the host without a Space directory header or prefix.
`nativeArtifactReadSchema` in `native-artifacts-contract.ts` parses the response:

```ts
{
  artifact: { id, kind, requirement, title, createdAt, source, interaction, incompleteAssets },
  payload: { version: 1, body: { format: 'html' | 'ui', content }, assets }
}
```

`source` is the canonical `{ sessionId, messageId, callId }`. The complete JSON
response is capped at 40 MiB, using the existing native page, image and payload
validators. It contains no manifest binding, private placement, storage fields,
credential or answer authority. HTML and OpenUI remain inert JSON strings.
Every route response has `Cache-Control: no-store` and
`X-Content-Type-Options: nosniff`. Unknown artifacts return 404; invalid selectors
or queries return 400; admission failures retain their owner's status and bounded
`{ code }`; an unavailable native reader
returns 501 `BOT_NATIVE_ARTIFACT_READ_UNAVAILABLE`.
Web, Electron, hosted mobile and Capacitor share this host route. VS Code has no
Bots backend. UI rendering, runtime injection and release remain parent-owned.

## Validation

`native-artifacts-host.test.js` constructs the actual local Bot host around the
non-Git calculator fixture. Managed render, origin inbox admission, authenticated
child capture, current Space transport, bounded reader and retained storage run
together. It covers positive capture wake routing, lost-wake restart and Space
reconnect after source deletion, foreign wakes, a missing capture that does not
block legacy startup/routing, ordinary page answers, zero file reads for 100
streaming deltas and admitted transfer drain before simulated transport teardown.
It also holds an actual legacy Space session restoration across stop and verifies
that startup finishes without admitting new recovery or failing normal shutdown.
Controlled local peers and disposable authentication replace external boundaries.
`native-artifacts-read.test.js` drives actual work allocation, child capture,
attachment, host registration and API authentication. It checks recovery after
restart, a downgrade to `read` and source removal, unchanged legacy JSON, missing
attachments, current-grant and association refusals, unsupported placement and
the held work lock. A disposable host copy restores correction-only read admission
and refuses the same read-tier request; the original owner succeeds.
`native-artifacts-split.test.js` covers the same owner lifecycle with an
acknowledged split work root, including exact authenticated child attachment,
lost-wake startup recovery, current-main author refusals, held read authority,
read-only retained access after source removal and transfer drain during stop.
The parent owns combined compiler checks, actual runtime injection and Docker
validation; these tests make no live container or production release claim.
