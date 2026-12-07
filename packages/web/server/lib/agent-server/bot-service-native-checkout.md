# Private native Bot checkout port

## Ownership

`createAgentBotNativeCheckouts(upstream, admission)` returns private `create`,
`resolve`, `readCheckpoint`, `inspect` and `adoptIsolated` callbacks for a future split work owner. No application
composition installs this adapter. Split work remains restricted to its existing
read-only path. This increment does not change that admission or mount placement.

The callbacks accept the existing `NativeCheckoutRequest` with the trusted
owner's registered canonical `{ project: { id, path }, owner: {
kind: 'native-session', botId, sessionId } }`. The front door allocates and
persists that exact work-root session ID before calling. It never treats model
input, public metadata, an auxiliary session or a legacy item as that owner.

Only `{ projectId, owner }` crosses the authenticated `BOT_SERVICE_ROUTE`, using
`native-checkout-create` or `native-checkout-resolve`. The strict, bounded wire
schema accepts no directory, branch, Git options, item, migration path or tool.
The agent resolves the ID against its project readers and canonical settings
registration, including the exact registered ID, before calling
`createNativeCheckoutOwner(dataDir)`. The existing native record and its
session-keyed lock remain the only checkout allocation and resolution authority.
No second receipt or ownership store is introduced.

The reply is exactly `{ directory, source }`, with the existing
`native-bot-checkout` transfer source. Its directory and source come from the
verified native binding, not request addresses. The codec checks source project,
Bot and session against the captured request as well as the existing operation
and digest envelope. The caller checks the returned source's parent against its
captured canonical project. A returned path is agent execution data; it never
authorizes a front-door filesystem operation.

### Checkpoint evidence read

The exact web counterpart is
`readCheckpoint(request: NativeCheckpointReadRequest, options?: CallOptions): Promise<BotNativeCheckpointEvidence>`.
`NativeCheckpointReadRequest` is the existing `NativeCheckoutRequest` plus
`checkpoint: { spaceId, startSha, regressionSha, resultSha, parentSha }`.
The private `native-checkout-read-checkpoint` RPC carries only
`{ projectId, owner, checkpoint }`. All commit IDs are full lowercase SHA-1 IDs,
matching the existing Bot Git contract. No checkout path, Space execution path,
command, revision expression or selected ref crosses this wire.

The reply contains `{ source, spaceId, startSha, regressionSha, resultSha,
parentSha, testFiles }`. It confirms execution facts only. A regression read
names its result as `regressionSha` and the captured start as `parentSha`; a
later fix names that pinned regression as its parent. Neither form selects a
phase, advances a ledger, adopts a result or grants proof or publication authority.

The same required `admission.assertCurrent` receives the entire frozen request
before dispatch and again after the checked reply. The future web ledger owner
must compare its durable capture and its exact current work association on both
calls: registered canonical project, Bot, native work-root, ready Space
placement, source directory, Space execution path and native source, plus this
Space/start/regression/result/parent capture. The callback must close over that
authoritative capture; Agent data cannot establish it. This adapter neither
loads that ledger nor supplies a replacement. The source in the reply must match
the request's project path, project ID, Bot and session; every checkpoint field
must match too, independently of the operation/digest envelope.

The Agent checks the current registry and existing native owner before and
after reading evidence under the native owner's `withCheckpointEvidence` lock.
It derives the source directory from that verified binding and
the Space refs from the validated IDs. The existing bounded `readSnapshot`
rechecks the captured native source, sidecar, start ref and chain. The exact
result must remain promoted, and both regression and result must have their
content-addressed immutable checkpoint pins. An ordinary preview or an object
merely present in Git is insufficient. The result's actual sole parent must
match the requested sequence, and the exact existing `readRegressionFiles`
checks the regression's sole start parent, tests-only paths, surviving tests and
unchanged tests at the result. The final binding must equal the initial binding.

This private immutable read also admits an `adopting` descriptor only when its
existing persisted intent names exactly the requested result, Space and native
source. That exception lets the sealed ledger independently verify a retained
candidate before resuming adoption. It never repairs or materializes the
checkout. Regular resolve, inspection and repository `withRead` remain ready-only.
The callback cannot re-enter that checkout lock. The owning contract is
[checkpoint evidence reads](../bots/production-worktree-checkpoint-read.md).

Failures return no evidence and preserve files, index, refs and descriptors.
Only existing temporary Git contexts and owner lock files are used. No Git
write, checkout adoption, code execution, new ledger, retry or cleanup operation
is added.

### Associated inspection and isolated adoption

The web methods are:

```ts
inspect(request: NativeCheckoutInspectionRequest, options?: CallOptions): Promise<CheckoutSnapshot>
adoptIsolated(request: NativeCheckoutAdoptionRequest, options?: CallOptions): Promise<{ readonly headSha: string }>
```

`NativeCheckoutInspectionRequest` is `{ project, owner, association }`, with the
same registered project and native owner as create/resolve, and the recorded
`association: { spaceId, source: NativeBotCheckoutSource }`.
`NativeCheckoutAdoptionRequest` adds the exact full lowercase `resultSha` and
reuses the production owner's request type.

The private operations are `native-checkout-inspect` with
`{ projectId, owner, association }`, returning `{ association, snapshot }`, and
`native-checkout-adopt-isolated` with `{ projectId, owner, association,
resultSha }`, returning `{ association, headSha }`. Strict bounded schemas and
the existing request/digest envelope apply. The shared snapshot codec is the
unchanged existing legacy snapshot schema, extracted into
`bot-service-native-checkout-snapshot-contract.ts` so both operations consume
one contract. The adapter checks every association field before exposing the
snapshot or head receipt; adoption additionally requires `headSha === resultSha`.
These methods never expose commands or caller-selected checkout paths.

For both operations the mandatory `assertCurrent` receives the entire frozen
request before dispatch and after the correlated reply. The backend may create
an operation-scoped adapter whose constructor callback closes over its full
durable ledger capture and the ledger-supplied `assertCurrent`. That callback
must recheck the exact current work, grant, project, source directory, Space
execution path, source and phase-authorized result. It must not treat a prior
checkpoint evidence receipt as authority. The callback runs outside Agent
checkout locks and must not reacquire a ledger lock already held by its caller.

Inspection resolves the native owner first, then calls the existing
`checkouts.inspect`. Under that operation's existing lock its admission callback
rechecks the exact registered request and the recorded native Space source/start
through `readSnapshot`, before and after the snapshot. The callback never calls
the locking resolver. Existing clean-state, index-flag, immutable base, topology
and final HEAD/binding checks remain in the production owner. Its snapshot is
execution data, with `remoteSha: null`; test/fix fields remain candidates.

Adoption calls the existing `checkouts.adoptIsolated` directly, without an initial
resolve. Under its existing lock the production owner checks registry, native
filesystem ownership, exact source/Space sidecar, captured start and promoted
result, commit ancestry and clean state. The Agent admission callback rechecks
the current registry/source immediately before the existing intent or resumed
materialization. Only that native checkout and its branch advance.

The production adoption intent remains the only write/recovery receipt. A failed
intent write preserves the old checkout. An interrupted persisted intent is
resumed only with its exact source, Space and result; a missing promotion,
changed source or different result refuses and retains that intent. A lost
successful HTTP reply can replay the same exact adoption after restart. The web
post-receipt callback may refuse after a completed write; that refusal does not
roll the checkout back. The backend retains the captured candidate and retries
only its exact existing intent when current admission allows it. No fallback,
replacement ledger, implicit export, rollback/reset or automatic retry is added.

### Captured start for the ledger backend

`readCheckpoint` requires `startSha`; it does not discover one.
`readStart(capture)` uses the existing authenticated
`GET /api/openchamber/space-transfer/<spaceId>/snapshot`, with
`directory=capture.project.path` and the encoded captured native source.
The Agent's existing `readSnapshot` verifies the registered source, sidecar,
start ref and chain before returning `SnapshotMetadata`. Its `.start` is the
captured start, while `.base`, `.staged`, `.source`, `.directory` and `.ref`
describe its checked transfer origin. The parent checks native source and
`.directory === capture.sourceDirectory`, then returns `.start`.
A native missing sidecar refuses; GET does not create a replacement snapshot.
This unit adds no start-read operation or transfer export.

## Invariants

- `admission.assertCurrent(request)` is required and runs before every create
  and resolve RPC, including repeated creation and resolution after restart.
  It receives a frozen captured project and native owner. Its trusted owner must
  consult current authoritative state and refuse unless execution is started,
  split Space placement is authorized, the Bot is enabled, the project is still
  registered at exactly that canonical path, and the exact server-allocated work
  root belongs to that Bot and project. Missing, replaced, archived or otherwise
  inadmissible work cannot borrow an existing native descriptor.
- The same callback must require an own project grant equal to `pr` or `merge`.
  `read` permits the existing clean project-copy path only, and must refuse both
  checkout operations before RPC. `pr` and `merge` have identical local checkout
  semantics. Neither authorizes publication, provider writes or a merge.
- The agent checks registration on every call. Native create/resolve verify the
  immutable private project, canonical path, Bot and session binding, directory
  and Git filesystem identities, repository, HEAD, branch and worktree topology.
  An ID in a request cannot reassign a recorded native owner.
- Resolve returns null only when the native descriptor does not exist.
  Unfinished creation/adoption, corrupt records, missing files, changed ownership,
  registry failures and transport failures propagate. They never select the
  primary checkout or authorize a replacement.
- Creation remains local and credential-free. It preserves primary files, index,
  HEAD and configuration. Failures retain the existing native owner's preparing
  record and local files under its documented recovery rules. A lost successful
  response can repeat the same native identity; this adapter performs no automatic
  retry, cleanup, reset or remote action.
- Future placement must retain this exact source and directory and resolve the
  same private owner again before reuse. The existing native transfer resolver
  checks the source independently. Allocation supplies no Space ID, grant,
  transfer, adoption, proof, publication or session execution permission.

## Decisions

### Why current admission remains an explicit owner callback

The agent's checkout descriptor proves filesystem ownership, but cannot prove
current front-door grants or work-root admission. A mandatory callback checks
those facts before each private RPC without copying definitions to the agent or
using an ordinary UI or model request as authority. The callback finishes before
the RPC enters the checkout lock, so it need not retain a work-owner lock while
waiting on agent Git.

### Why replies contain placement data instead of native records

Placement needs the verified source directory and transfer association. Returning
filesystem identities, refs or publication state would expose additional private
mechanics without supplying any new admission evidence.

### Why checkpoint evidence uses existing transfer and regression authority

The transfer sidecar and immutable pins already bind the native source and
checkpoint provenance; the Bot regression reader already owns file policy.
Reusing both avoids a second checkpoint ledger or a looser remote file reader.
Current phase and work authority remain with the future web ledger's required
admission callback.

## Validation

Run from the repository root:

```sh
GIT_MASTER=1 bun run --cwd packages/web test server/lib/agent-server/bot-service-native-checkout.test.js --maxWorkers 1
GIT_MASTER=1 bun run --cwd packages/web test server/lib/agent-server/bot-service-native-checkpoint.test.js --maxWorkers 1
GIT_MASTER=1 bun run --cwd packages/web test server/lib/agent-server/bot-service-native-checkout-correction.test.js --maxWorkers 1
```

The controlled authenticated HTTP fixture runs the real native checkout owner on
disposable local Git repositories. It covers stable concurrent creation and
restart resolution, native transfer-source resolution, current caller refusal
before either RPC, agent registration and immutable-owner refusal, incomplete
records, authentication, bounded inputs and unrelated replies. Primary staged,
unstaged, untracked and committed data, index, HEAD and configuration are retained
while the owned checkout starts from a different local default base. Disposable
module mutations remove current admission, the captured parent check, exact
registered-ID validation and semantic reply association separately. The same
refusal probes must fail against each changed copy and pass against the original.

The checkpoint suite reuses the disposable transfer fixture with real
authenticated loopback HTTP. A calculator test fails at the regression tree and
passes at the fixed tree. Separate evidence reads leave the complete primary
and native checkout states unchanged. It covers current association before and
after RPC, frozen capture, differing valid owner/project/Space/input, normal
authentication, strict inputs, unrelated replies, moved promotion, missing pins,
actual parent order and the existing unchanged-regression-file policy. A
disposable handler removes the pin check; the same refusal assertion must fail
then pass with the original handler. Transfer itself remains unchanged.

Admission in this fixture is controlled. The parent owns production current-work
admission, compiler checks and application integration. These tests establish no
model inference, account permissions, Docker isolation, publication or merge.

The correction RPC fixture exercises associated inspection, actual adoption and
post-adoption snapshot candidates using the existing disposable calculator and
authenticated local HTTP. It checks primary preservation, frozen capture,
before/after web admission, strict input and authentication, unrelated replies,
independent Agent scope and dirty refusal. A controlled filesystem interruption
after actual intent persistence proves exact-intent recovery; losing the later
successful reply proves ready replay after reconstruction. A disposable adapter
removes the pre-write web admission: the same unchanged-checkout assertion must
fail even though post-receipt admission still refuses.

Web, Electron, hosted mobile and Capacitor keep their current split work behavior;
this port is unmounted in each. VS Code has no Bot backend.
