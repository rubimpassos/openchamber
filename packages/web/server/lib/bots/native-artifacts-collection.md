# Native artifact collection

## Ownership

`createNativeArtifactCollection({ dataDir, authority, transportFor })` owns private
host collection for the single local correction root captured by
`createNativeArtifactOriginAuthority`. It constructs the existing
`createNativeArtifacts` retained store and exposes it as `artifacts`.
`transportFor(scope)` must return the authenticated captured pull/chunk transport
for that exact recorded Space, binding and origin. It must never render again,
read a child-selected host path or fall back to host OpenCode.

`collect({ spaceId, artifactId? })` performs one finite pass. With a wake ID it
selects matching already admitted origins; without one it recovers all admitted
origins for this root. `flush()` drains collection calls already in flight. The
host stops admitting new calls before flushing and retains its existing child
capture shutdown order. This module mounts no events, routes or timers.

## Invariants

- `authority.readOrigins(spaceId)` reads only the fixed root's version-1 durable
  origin catalog under current correction authority. It checks the event's
  trusted transport Space against the recorded binding even for an empty catalog.
  Its detached origin list is bounded by the existing 4,096-record and 4 MiB
  catalog limits. It neither admits new origins nor reads live SDK messages.
- The optional wake ID filters stable IDs derived from those origins. An unknown
  or foreign ID selects nothing. The wake supplies no source identity, directory,
  binding, requirement or capture evidence.
- Each selected origin re-enters existing source/current grant and requirement
  checks independently. An attached payload is read and validated from the host
  store first, then its binding and requirement are checked under fresh held
  current authority before returning attached success. Otherwise the existing typed `collectNativeArtifact` validates
  captured manifests, chunks and payload digests and repeats attachment authority.
- Source admission alone does not establish capture. A missing captured manifest
  remains a failed collection. The owner never rebuilds bytes from retained render
  input or reads source files to fill a missing capture.
- A failed origin does not stop later origins. Successful attachments persist;
  existing evidence is never deleted or replaced. After the pass, failures are
  reported together in an `AggregateError`. An explicit later pass can finish
  unavailable origins. There is no retry or polling loop.
- Restart reconstructs both authority and retained store from existing records.
  Lost wakes recover from admitted origins and durable child captures. Deleted
  SDK messages do not erase admission; deleted execution captures do not erase
  already attached evidence. Retained reads keep their existing access rules.
  Recovery only reports complete success when every selected origin is available.
- Ordinary page rendering, page answers, legacy artifact catalogs, child HTTP
  services and existing shutdown operations remain with their current owners.
  Web, Electron, hosted mobile and Capacitor use the same server owner. VS Code
  has no Bots backend.

## Decisions

### Why recovery enumerates admitted origins

The origin catalog durably records exact message/call identity before capture.
That permits bounded recovery without trusting a child inventory or inventing
capture. An admitted call that never captured reports unavailable; a call absent
from the catalog cannot acquire authority through a wake.

### Why retained evidence is checked before pulling again

The host's validated immutable attachment is already the evidence. Requiring the
execution snapshot for every pass would make successful retention depend on a
Space that may later disappear. Collection still checks the current origin and
requirement before reusing the attached result.

## Host composition

The local [native artifact host](native-artifacts-host.md) constructs this owner
from the recorded root's actual work, placement and Bot authority. It injects
`createNativeArtifactSpaceTransport` for the exact recorded scope, selects roots
from private work records and routes bounded captured-Space wakes before the
legacy session-index early return. Startup and Space reconnect recover admitted
origins independently of legacy recovery.

Host stop closes new wake admission and drains admitted transfers before the
outer runtime tears down transport. The host adapter confines the work owner's
readiness exception to the asynchronous lifetime of an admitted collection, while
retaining held work, grant and binding checks. It creates no child drain, public
read route or UI entry. The remaining runtime capture injection and private
retained-reading seam are documented there.

## Validation

`native-artifacts-collection.test.ts` drives the actual work/placement origin
authority, durable execution capture, in-process authenticated native service,
typed transport/collector and host retained store with calculator HTML. It covers
a failed wake followed by restart and deleted SDK input, retained reuse after
execution capture removal, foreign Space and wake refusal, auxiliary refusal,
partial recovery without fabricated capture, current requirement changes and
requirement removal between source verification and retained reuse, plus in-flight
transfer shutdown success/failure. Controlled peers replace external
Space and SDK wire boundaries only. This proves no production mount, child HTTP
adapter, real account, provider or container.
