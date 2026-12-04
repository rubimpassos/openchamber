# Native Bot work Space placement

## Ownership

`work-space-placement.ts` owns the private allocation of an ordinary Space for one
native work root. `createBotWorkSpacePlacement({ dataDir, getSpacesHost })` returns
`ensure(request)` and `reuse(scope)`. Both return `BotWorkSpacePlacementResult`.
Local chat composition injects `createNativeCheckoutOwner(dataDir)` through the
private `nativeCheckouts` dependency. The private split owner supplies its
authenticated agent port through that same dependency. Placement consumes only
the verified directory from create/resolve, so neither adapter fabricates a full
local checkout binding.
The exported request, scope, binding and options types live in the same file.

The private `readNativeCorrectionCapture(scope)` returns only a ready
`BotWorkNativeCorrectionCapture` for the same root, Bot, registered project path
and captured native source. It reads the existing placement record under its
file lock. It does not resolve a checkout, take the allocation owner lock, probe
the runtime or expose `fetchImpl`. Work admission supplies current project grants;
the journey owns current Space checks at export.

`readSplitCapture(scope)` reads the saved split-main association for either
project-backed or native-checkout work. It grants no transport and performs no
checkout resolution. `readSplitNativeCapture` additionally requires the native
checkout source; checkout admission keeps that restriction.

`results(scope)` provides the captured split Space transport for result reads
and separately admitted synthetic delivery. It requires a ready private split
capture and repeats the normal Space identity, provider-access and hardening
checks on every request. It does not resolve or authorize use of the source
checkout. The collector owns native source/receiver identity, current grants and
association; any waking delivery still uses normal private work admission and
profile refresh.

`work-session-backends.ts` assembles the existing native SDK operations from
those captured clients. Ordinary `dispatchBackend` retains checkout-backed reuse;
the separate private `dispatchResultBackend` selects `results`. Neither backend
establishes collector source, receiver or wake authority on its own.

The trusted caller allocates the root session ID first and supplies canonical
`rootSessionId`, `botId`, `projectId` and `hostDirectory`. `ensure` additionally
takes the display `name`, registered `{ kind: 'project', directory }` source,
current project `access`, Bot `space` options and resolved `selection.providerID`.
The input source must name the captured host project directory. Only that provider's explicit reference passes
through `readBotSpaceOptions`; no ambient access is discovered.

The caller owns current Bot enablement, project grants and registration, provider
selection, enterprise admission, native session creation, permissions and dispatch.
Auxiliaries call `reuse` with their owner's captured root ID and scope. This unit
does not install a transport, start a session, register results or resume a Space.
The existing Spaces journey retains provisioning, grants, rollback and cleanup.

For a new root with `pr` or `merge` access, placement persists its pending identity
before requesting the verified native
checkout for `{ kind: 'native-session', botId, sessionId: rootSessionId }` after
the caller's current registered-project and grant check and explicit provider
validation. It passes the checkout directory privately as `sourceDirectory`,
with `{ kind: 'native-bot-checkout', projectDirectory, projectId, botId,
sessionId }` as the transfer source. The main registered project remains
`projectDirectory`; the copied source is the checkout. `read` roots copy the
normal clean project without allocating a checkout.

## Invariants

- Records use the existing atomic, locked adapter store under
  `<dataDir>/bots/work-space-placement/`, keyed only by `{ rootSessionId }`.
   Identity, project, host directory, provider and source stay fixed. Allocation
   captures one Space ID and execution directory through `onAllocated`, before
   provisioning. The captured directory belongs to that exact Space.
- Split placement captures the exact admitted `BotMainRequest` in the same record.
  Before checkout allocation it already binds that main, Bot, registered project,
  work root, provider and native source. The agent admission callback reads this
  record without taking its allocation lock. Failed persistence starts no checkout.
  After checkout creation returns, the caller repeats current placement admission
  immediately before Space provisioning. That check requires no further agent RPC.
- Native bindings retain the exact `sourceDirectory` privately once creation returns.
  Their source must name the same project, Bot and root session as the binding.
  Reuse resolves the native owner again and requires that exact directory before
  executing a request in the Space. Split admission first probes only that
  captured Space's native root to check its current identity and archive state.
  A missing or changed owner refuses.
  A ready native binding requires that directory. Pending and failed creation
  can retain the identity without a returned directory. Existing version-1
  project bindings remain readable without conversion.
- `pending` carries no execution capability. An interrupted pending record stays
  pending after restart. A failed allocation stays `unavailable`, including its
  partial capture, and never authorizes a replacement allocation.
- `ready` requires the completed ordinary journey, exact listed project and
  execution directory, general purpose, running state, granted selected-provider
  access, no access failure or damage, and empty `manager.verify` violations.
  Restart reuses the recorded capture with fresh checks. A later runtime outage
  withholds access while preserving a previously ready binding.
- Only a ready result exposes `fetchImpl`. Every use checks current availability
  and verification again, then invokes the existing `botSpaceFetch` for the
  captured Space ID. Its credential stripping, bounded response, timeout and
  dispatcher transport remain intact. Responses from inside remain untrusted.
- Missing bindings, disabled Spaces and failures provide no host fallback.
  Corrupt state and failed persistence propagate; they never mean an empty
   authoritative binding or permission to retry provisioning.
- A checkout retained after a lost response, later placement write or provisioning failure remains
  owned by that root for inspection. Placement never removes or substitutes it.
  Pending or unavailable placement records cannot authorize another Space.

## Decisions

### Why failed allocation retains its capture

Provisioning may have happened before an error reached the owner. Replacing an
uncertain allocation could orphan a running Space. The ordinary journey owns
rollback, and this adapter preserves the identity for attention and inspection.

### Why reuse reads captured placement

Current Bot options can change after allocation. Re-reading those options to pick
another place or deliver new grants would change the execution authority of an
existing work root. Reuse keeps the capture and checks its present availability.
This includes project-backed roots whose current grant later becomes `pr` or
`merge`: auxiliaries retain the original source and Space, with no migration.

### Why native ownership precedes transfer

The checkout owner chooses and verifies the local base and checkout topology.
Placement retains that owner's association so the transfer resolver can verify
the same source at use time. A source descriptor carries no path authority, and
this composition mounts no import, adoption or publication command.

### Why correction capture does not use reuse

Native adoption and inspection already hold the checkout lock when they request
application admission. Reuse resolves that same checkout, and allocation can
hold the placement owner lock while waiting for it. A file-only capture read
avoids both a recursive checkout acquisition and an owner-lock inversion.
Ready source identity remains immutable; current application admission and
the journey's exclusive export checks supply the remaining authority.

### Why split checkout admission reads the session separately

Ready split work must still name a current, unarchived native root. Its admission
probe uses the captured Space transport after the normal Space checks, without
resolving the checkout recursively. Only an active creation call can temporarily
precede the native session's existence. A durable work binding alone grants no
such exemption after an interrupted create or owner reconstruction.

### Why results do not require an active checkout

A correction work root can be archived while its auxiliary finishes. Result
reads and a non-resuming message use the already captured Space, without running
or applying the checkout, so they keep Space verification independently of the
active-root checkout gate. Reusing normal dispatch admission there would prevent
the archived root from receiving its result. A waking message retains that
normal admission and its current checkout, native root and profile checks.

Web and Electron use this local server composition. Hosted mobile and Capacitor
use the same server routes. VS Code has no Bot or Spaces backend.

## Validation

Run `bun run test -- server/lib/bots/work-space-placement.test.js` from
`packages/web`. The controlled fixture covers durable allocation ordering,
restart reuse, captured transport, access loss, scope mismatch, verification
failure, partial allocation and interrupted-owner recovery. It creates no real
Space and proves no container isolation, provider inference or complete Bot flow.
`work-sessions.native.test.js` composes native admission with real disposable
checkout owners and a controlled Space transport. It covers current `pr` and
`merge` access, a default base distinct from the primary checkout, read-only
allocation exclusion, grant and registration loss, restart owner checks and
auxiliary reuse. It establishes local placement, without a Docker or publication
claim.
`split-owner-native.test.js` supplies the authenticated agent checkout port to
this same owner. It covers preallocation persistence, exact source transfer,
restart resolution, current grants, missing/archived roots, changed private
associations, replay and primary checkout preservation using disposable Git repos.
