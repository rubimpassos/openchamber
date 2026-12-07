# Production bot checkout and isolated adoption

## Ownership

`production-worktrees.ts` owns the private bot checkout lifecycle through the emitted `production-worktrees.js` API. Its direct TypeScript modules own persisted checkout contracts, filesystem/repository attribution, immutable publication branch reservations, snapshots and adoption. `production-git.ts` owns bounded Git plumbing and exact-account object fetching through the emitted `production-git.js` path and existing credential broker. `service-context.ts` resolves the selected server identity and repository through the emitted `service-context.js` path. `production-pull-requests.ts` supplies private bot authority to the existing PR loop through the unchanged `production-pull-requests.js` import. Provider content writes remain in `services.js`.

Local Bot Git uses the existing private bundle Git wrapper with an operation-local
global config trusting exactly the checked directory. It loads no ambient global
hooks or credentials. A retained migration path also receives exact-directory
global trust for existing shared Git readers, only after its checkout and Git
directory match the owner mapping's inode identities. That trust grants no
coordinator or filesystem authority.

Spaces owns imported content. `isolated-stages.exportSnapshot` calls `journey.previewApply`, which calls `codeOut.bringCodeOut` before describing the apply. Code out fetches the exact result into a quarantine, checks Git objects and sizes its history, then promotes it under `refs/openchamber/spaces/<spaceId>/result`. A string reported by the agent confers no adoption authority.

### Composition

```js
const context = createBotServiceContext({ identities, services, fetchImpl, policyOptions,
  resolveDiscordTarget });
const worktrees = createProductionBotWorktrees({ dataDir, context,
  readItem: async (projectId, itemId) => (await store.read(projectId)).items.find(item => item.id === itemId),
  disposeInstance });

// After the recorded isolated fixing turn completed, before proof/inspection.
const exported = await isolated.exportSnapshot({ projectId: project.id, itemId: item.id });
if (exported.repository !== item.worktree) throw new Error('Isolated result repository changed');
await worktrees.adoptIsolated({ project, bot, item, resultSha: exported.resultSha });
const snapshot = await worktrees.inspect({ project, bot, item });
```

`adoptIsolated({ project, bot, item, resultSha, spaceId?, association? })` returns `{ headSha }` on success. Its caller must obtain the result and space ID from the item's recorded isolated-stage owner and match the returned repository with the recorded owned checkout. A supplied `spaceId` derives the expected source from the private checkout owner and requires matching persisted transfer metadata, start ref and that exact space's promoted result ref. The optional explicit `association` is `{ spaceId, source }` and must agree with a supplied `spaceId`. Interrupted adoption persists the association and requires it again on retry. Single-account callers without either field retain the existing promoted-ref check. It rejects an ordinary host bot, an unpromoted SHA, a changed selected identity, dirty/ignored data, hidden index flags and ancestry that drops the recorded base or current bot head.

`resolveTransferSource(source, { trustedMigrationPath } = {})` accepts the strict `bot-checkout` descriptor from
[Spaces](../spaces/DOCUMENTATION.md#front-door-source) and returns its checked
owned directory. The caller first verifies registration of the parent and its
canonical project ID. The helper reads the authoritative item and reuses the
private record, directory/Git filesystem identities, branch, repository and
worktree topology checks. Only a ready checkout resolves. The key is exactly
`${itemId}:worktree`; the descriptor cannot choose a checkout path. Both methods
are internal owners consumed by the agent service, with no owner callback.

### Retained migration paths

`readTrustedBotMigrationPaths({ dataDir: ownerDataDir })`, exported from
`production-worktrees.js`, reads only owner `bots/migration-paths.json` and returns
frozen entries. A missing file returns an empty list; malformed contents fail
with `BOT_MIGRATION_PATH_AUTHORITY_INVALID`. Composition captures that list from
the owner's local data directory and attaches the matching entry as
`request.trustedMigrationPath` to worktree operations, including
`readPublication`. The agent's copied mapping and returned snapshots supply no
authority. The entry is exactly
`{ projectId, itemId, directory, directoryIdentity, gitDirectory, gitIdentity }`.

A private checkout outside the current agent data root requires that entry or
fails with `BOT_MIGRATION_PATH_AUTHORITY_REQUIRED`. All 6 fields must match its
existing descriptor or it fails with `BOT_MIGRATION_PATH_AUTHORITY_MISMATCH`.
Existing item/project/branch, directory/Git inode and topology checks still run.
Descriptors, operation paths and live directories keep their original values.
An entry cannot recreate a missing private descriptor or reserve a replacement
checkout under the new data root.
This consumes the explicit mapping supplied during
[account migration](../host-install/DOCUMENTATION.md#bot-state-at-first-separation);
it grants no new path from an agent response.

The optional constructor dependency `advanceCheckout` defaults to `advanceBotCheckout`; tests inject interruption at that owning mutation boundary. Production composition needs no new dependency.

`readItem` returns the complete authoritative item for cleanup admission. Account selections require exactly one registered matching `github-account` identity. App selections name an exact private identity ID. Missing or ambiguous identities refuse. Selected Discord identities require server-owned captured routing through `resolveDiscordTarget`.

### Native local checkout foundation

`createNativeCheckoutOwner(dataDir)` in `production-worktree-owner.ts` exposes
`create(request)`, `resolve(request)`, private guarded `adoptIsolated` and native
publication reservation bind/read, with the typed `NativeCheckoutOwner`
contract in `production-worktree-contracts.ts`. The request carries a registered
`project: { id, path }` and an owner key
`{ kind: 'native-session', botId, sessionId }`. Its caller must establish private
session ownership and current project grants before using it. The binding alone
grants no inference, correction, transfer, cleanup or publication authority.
Local native isolated work placement uses creation only after current registered
project and correction-access admission; see [work Space placement](work-space-placement.md).

One session ID selects one record under `bot-worktrees/native/<sha256(sessionId)>.json`
and one checkout beside it, on `bot-native/<sha256(sessionId)>`. Another bot,
project or canonical project path cannot rebind that session. Legacy item records,
`${projectId}\0${itemId}` locations, checkout keys, `bot/<itemId>` branches,
migration authorities and publication reservations retain their existing contracts.
Native records cannot be supplied as item records.

The host-only `withRead(request, admission, operation)` port takes the same native
checkout lock, rechecks `admission.assertCurrent`, current registered project and
ready checkout filesystem/repository identity before and after the callback, and
refuses a changed binding. It performs no clean, index refresh or materialization.
Its callback receives the verified binding and must not re-enter that lock.
The private [immutable review reader](native-work-review.md#private-immutable-repository-content)
uses this scope for bounded object reads. The caller still owns the exact current
read grant; a ready descriptor alone grants no content access.

Creation uses the existing local base resolver and bounded Git wrapper to allocate
a detached checkout without files. After capturing filesystem identities, it uses
`createBotCheckoutGit` and guarded native checkout for population, then creates
the exact local ref with a zero-old-SHA comparison. Local gitlinks remain
unpopulated, with submodule recursion disabled. Allocation and population retain
the existing operation-local `core.longpaths=true` override.
It resolves no provider credential and performs no network action. A binding
returns only after the shared directory/Git inode, canonical path, repository,
HEAD and topology verifier passes. Both methods take the session's cross-process
file lock. `resolve` returns null only for a missing descriptor; a malformed
descriptor, changed ownership, missing checkout or unfinished creation throws.

Version-1 native records are a separate strict format. Atomic mode-0600 writes
persist `preparing` before materialization and capture filesystem identities
before attaching the branch. The final write records `ready`. Failure before
the first write leaves creation retryable; later failure retains the preparing
descriptor and any local checkout/ref for inspection. It neither removes local
data nor replays materialization. Ready bindings can reopen after restart and
need no stored-data migration. Returned binding objects and owner keys are frozen.

### Private native adoption

`adoptIsolated(request, admission)` accepts `NativeCheckoutAdoptionRequest`:
`{ project: { id, path }, owner: { kind: 'native-session', botId, sessionId },
resultSha, association: { spaceId, source } }`. The source must be the strict
`native-bot-checkout` descriptor derived from this private checkout. The return
value is exactly `{ headSha }`. This is an injectable internal operation with no
runtime, route or tool mounting.

`NativeCheckoutAdoptionAdmission` requires `readSettings` and
`assertCurrent(request)`. Under the same session file lock as creation and
resolution, adoption checks current registered canonical project membership and
the exact project ID, private owner, filesystem identities and topology. It
requires the bounded transfer sidecar, exact native source and checkout directory,
recorded start ref and that Space's exact promoted result ref. Native adoption
has no global promoted-ref search and accepts no migration authority.

The application callback runs inside that lock before an intent write or
materialization, on every attempt including recovery and unchanged-result replay.
It must recheck current correction access, private Bot session ownership and the
session's captured Space against the supplied association. The checkout owner
cannot establish those application facts from its storage descriptor. The request,
owner, project and association source passed to the callback are frozen. An absent
dependency or a refused callback leaves the checkout and intent unchanged.

The adoption module shares exact association checks, filter-safe clean/index
inspection, guarded materialization and branch CAS with the legacy item owner.
The result must descend from the native recorded base and current checkout head.
Before materialization a native `adopting` record durably retains
`{ fromSha, resultSha, resultRef, association }`. Only that state carries an
intent, and its association is mandatory. Old preparing/ready native records and
legacy item descriptors retain version 1 and need no conversion.

Ordinary native create and resolve refuse `adopting`; transfer resolution
therefore cannot make an interrupted checkout available. Retrying the exact
result and association with fresh admission can finish a clean old checkout, a
fully materialized detached result, or a completed branch update. Failure keeps
the intent and local files for recovery; changed history, partial files or new
local data refuse rather than resetting them. Finalization removes only the
intent and returns the owner to `ready`. No cleanup, proof, effects, signing,
publication or merge capability is provided by this operation.

`createNativeBotTransferSourceResolver({ dataDir, readSettings })` in
`native-transfer-source.ts` is the private receiver port for an existing native
checkout. It accepts only the separate `native-bot-checkout` transfer descriptor,
rechecks the registered canonical project and exact project ID, then returns only
`createNativeCheckoutOwner(dataDir).resolve`'s verified directory for
`{ kind: 'native-session', botId, sessionId }`. Missing owners and unfinished or
changed checkouts refuse. This port neither creates a checkout nor reads a
legacy item.

Trusted receiver composition may inject this function as
`registerSpaceTransferRoutes(..., { resolveNativeTransferSource })`. Omission
refuses native sources with `agent_source_unavailable`. Local server composition
injects it into Spaces and the authenticated agent transfer routes. The transfer source contains no checkout address,
migration authority, admission or publication capability. The parent still owns
native session/project-grant admission and must pass the verified checkout
directory through the journey's private `sourceDirectory` option.

The unmounted split-owner allocation/resolve adapter uses the same native owner
through the authenticated Bot service. Its bounded, ID-only inputs, current
admission dependency and placement-only reply are documented in
[the private checkout port](../agent-server/bot-service-native-checkout.md).
It changes no native descriptor or transfer association format.

Same-process composition supplies that function as
`createSpacesHost({ resolveNativeTransferSource })`, using the local server's
registered-project reader and checkout data directory. The local transfer owner
checks the resolver and persisted source on every associated operation, and
keeps the same bounded snapshot sidecar and source-associated result receipt.
Native admission belongs to the work-session owner; adoption remains unmounted.

`production-worktree-module.test.js` exercises this API through actual emitted
owners with disposable local repositories. It covers concurrent replay, restart,
legacy coexistence, primary staged/unstaged/untracked data, identity/topology
refusal, unowned paths/refs, failed writes, arriving-data refusal with retention
and local gitlinks without submodule fetching.

### Why context types reuse provider contracts

The context uses the credential resolver's identity fields and GitHub-specific
credential result, and the existing schemas own destination shapes. The context
parses transition responses and captured Discord destinations at their existing
boundaries. It does not add a second identity store or provider validation path.
Captured GitHub bindings retain their identity revision when the current Bot
selection changes, while repository resolution still checks the current remote.
Discord routing receives the original project, Bot and item objects.

### Why bot feedback uses a narrow reader contract

The GitHub feedback owner accepts GraphQL and only the 4 REST reads it calls,
with unknown payloads parsed by that owner. The bot adapter implements those
reads through its selected credential; requiring the complete Octokit client
would claim mutation capabilities and SDK methods the adapter does not expose.
PR service reads derive their results from the existing GitHub adapter, while
watch authority and admission retain the fix-loop contracts. Captured GitHub
bindings may resolve without a current Bot selection.

`createBotServiceContext` returns `serviceContext`, `github`, `repository` and
`author`. The runtime receives `serviceContext`; both production adapters receive
the context object. GitHub credentials stay server-private. Service slots are
assembled locally and only the requested service is resolved. Destination parsing
retains the existing GitHub URL checks beyond the shared remote display parser,
including credential and extra-path refusal.

### Publication reservation

`bindPublication({ project, bot, item, branch })` returns exactly `{ publicationBranch }`. The caller selects a repository-compliant remote name after investigation. The owned local branch remains the literal `bot/<itemId>`. The same name can serve both roles, but it still requires a reservation. This server-internal method has no route or tool entrypoint.

Binding verifies the ready checkout, repository and selected identity through `context.github`. A new binding reads the authoritative item and rejects existing PR metadata or any `git.push` or `pr.*` effect, including refused and completed effects. An already committed binding can replay during later fixing rounds. The coordinator owns private execution descriptors and must preserve their existing publication destination. A caller's `item.publicationBranch` grants no ownership; when supplied, it must already match the optional private owner field.

A new reservation rejects the recorded or current default branch and every preexisting remote candidate, including a candidate at the checkout's SHA. Only a provider 404 proves absence. Binding performs reads only; it creates no remote ref and bypasses no repository rule. Publication must still use the provider's guarded ref creation and admission checks because an external actor can create a ref after reservation.

`readPublication({ repositoryId, botId, itemId })` returns `null` for an unbound owner, or exactly `{ publicationBranch, localBranch, directory, identityId, identityRevision }`. The returned identity is the captured private identity. It does not resolve current credentials or require the checkout to remain on disk. This lets the coordinator recover a lost item projection and read closure authority from ready, removing and removed owners. Missing owners, malformed files, lost reservation linkage, unsupported lifecycle states and disagreement with any captured ownership field throw. An already bound owner with a missing registry also throws.

Reservations live in `bot-worktrees/<sha256(repositoryId)>.publications.json`. The version-1 registry contains the repository ID and exclusive `{ publicationBranch, owner }` entries. Each entry captures all fixed private ownership fields, including project/path, repository, bot/item, local branch, checkout key, filesystem identities, base and selected identity revision. No credentials are stored. The optional owner `publicationBranch` is additive; legacy version-1 owners without it remain valid.

The registry accepts two strict owner shapes. Legacy item entries retain their
original shape, key and serialized fields. A native entry has the native checkout
fields, its separate `{ kind: 'native-session', botId, sessionId }` owner key and
a required `publication` binding. The kind scopes uniqueness, so an item ID and
session ID with the same text cannot alias. Branch names remain exclusive across
both shapes. Existing version-1 documents require no conversion; older readers
that do not recognize native entries cannot consume a mixed registry.

### Private native publication reservations

`createNativeCheckoutOwner(dataDir)` exposes:

```ts
bindPublication(request: NativeCheckoutRequest & { branch: string },
  admission: NativePublicationAdmission): Promise<{ publicationBranch: string }>;
readPublication(request: NativeCheckoutRequest,
  admission: Pick<NativePublicationAdmission, 'readSettings' | 'assertCurrent'>):
  Promise<NativePublicationView | null>;
```

These methods are private and unmounted. The bind request selects a candidate
remote branch, never a checkout directory or local branch. Both methods resolve
the exact private ready native checkout and current registered canonical project.
Preparing or adopting checkouts, changed filesystem identities and wrong native
owners refuse.

The required application port has `readSettings` and
`assertCurrent({ checkout, publication, publicationBranch })`.
`checkout` is the verified native binding; `publication` is the captured binding
or null, including a reservation whose owner projection has not committed yet.
The port must recheck current project publication access, exact private Bot
session ownership, selected identity and publication history. With no captured
reservation it must refuse prior publication effects or PR history. With a
reservation it must permit replay only when that history belongs to the same
captured publication. The port returns exactly
`{ identityId, identityRevision, target: { repositoryId, owner, repo } }`.

Bind additionally requires `readDefaultBranch(identity)` and
`readRemoteBranch(identity, branch)`. The latter returns
`{ kind: 'present', headSha }` or `{ kind: 'missing' }`; only an authoritative
provider 404 may become `missing`. Permission errors, unreadable responses and
network failures must throw. Only these provider reads run here. The operation
rejects the recorded base, the current provider default and any existing remote
branch, even at the same SHA. A committed reservation replays without repeating
absence checks, because the remote may now legitimately exist.

Every callback runs with the native owner lock followed by the same repository
lock legacy reservations use. The captured publication identity and target are
immutable. Native local `identityId: 'local'` keeps its filesystem-ownership
meaning; the selected provider identity lives only in `publication`. Bind saves
the shared registry first, then the additive native owner `publication` field.
A failed or ambiguously completed write retains committed reservations. The same
owner, identity, target and branch can finish the owner write after restart.
Another owner or replacement branch cannot claim it. Read refuses incomplete or
lost linkage and returns null only for a verified, admitted unbound checkout.
Its bound view is the captured publication plus `{ localBranch, directory }`.

`repositoryId` is the existing local repository filesystem identity, shared by
linked worktrees. The publication target must carry exactly that same ID; no
distinct provider repository ID is introduced. The captured GitHub `owner` and
`repo` separately fix the remote destination. Another clone has its own local
registry, as it does for legacy items.

A reservation grants no permission to push, sign, open a PR or merge. The eventual
caller must still obtain current execution admission and use guarded provider
creation, because an external actor can create the remote branch after this read.
No publication mutation, effect dispatch or runtime composition is provided here.

### Private native reservation adapter

`createNativeWorkPublicationReservation` in
`native-work-publication-reservation.ts` composes these bind/read operations with
the actual `createBotServiceContext().github`, `defaultBranch` and `remoteHead`
readers. Its methods accept only a session ID and, for binding, a candidate branch.
Bind returns `{ publicationBranch }`; read returns the captured publication
identity/target/branch or null, without a directory, local ref or credential.
It adds no storage format, registry, policy evaluator, route or tool.

The required `NativeWorkPublicationAdmission` supplies registered-project
`readSettings`, trusted `withCurrent(sessionId, operation)` and `assertHistory`.
`withCurrent` must supply the authoritative Bot definition and exact stored work
under its private owner lock. The adapter requires local mode, an enabled Bot,
an own project grant equal to `pr` or `merge`, and the exact work root and project.
It captures the request in a short initial callback, then repeats current
admission under the checkout owner's lock. It never holds the work lock while
entering the checkout owner.

`assertHistory(current, scope, identity)` is mandatory on every bind/read,
including unbound reads and replay. Its owner must refuse publication history
without a captured reservation, and admit later history only for that same
captured publication. Required proof/judgment admission belongs to this trusted
port. Native correction supplies a candidate, not this history authority.
There is currently no production native publication-history/proof admission
port or composition here. Omission has no permissive default; no legacy item,
empty effects ledger or inferred authority is synthesized.

Current selection resolves without a captured identity override so the checkout
owner can detect identity and revision changes. Provider branch/default reads
resolve the exact returned binding again, retaining repository-target checks and
keeping credentials inside the context. Only `remoteHead`'s provider 404 becomes
absence. The checkout owner retains all reservation, immutable replay and
persistence recovery rules. Credential acquisition remains with the existing
service context, including its App installation authentication exchange; this
adapter adds only repository/default and branch GET queries.

The lock order is owner record, then repository reservation. A legacy read first locates a reservation under the repository lock, releases it, then takes both locks in that order and revalidates the complete linkage. Each JSON write uses a unique same-directory mode-0600 temporary file and rename. The registry commits before the owner's optional field. If the owner write fails, the reservation remains spent and the old owner remains valid. Repeating binding with the same owner and branch completes that write without treating a now-existing remote as new ownership. A different owner or replacement branch refuses. Reads refuse the incomplete linkage until this replay finishes. No automatic rollback frees the branch.

Cleanup retains both files indefinitely, including removed owner metadata. It removes only the original local ref and owned checkout. There is no retention eviction or power-loss durability guarantee.

PR composition remains:

```js
const { pullRequests, botWatch } = createProductionBotPullRequests({ context, services,
  getFixLoopRuntime: () => fixLoopRuntime,
  receiveFeedback: (projectId, itemId, event) => botsRuntime.receiveFeedback(projectId, itemId, event),
  reviewApps: approvedReviewApps });
fixLoopRuntime = createFixLoopRuntime({ ...existingFixLoopDependencies, botWatch });
```

`reviewApps` is an explicit server allowlist of `{ slug, appId }`. Human feedback retains the existing repository write/admin check. Bot watches have no per-round iteration cap; ordinary user loops keep their existing cap and account binding.

### Runtime behavior

| Runtime | Behavior |
|---|---|
| Web | Server owns adoption, inspection and publication admission. |
| Electron | Uses the same in-process server. |
| Hosted mobile | Uses authenticated server routes. |
| Capacitor mobile | Uses authenticated server routes. |
| VS Code | Unsupported; no bot worktree owner is constructed. |

## Invariants

- The bot branch is exactly `bot/<itemId>`, with its recorded owned path and checkout/metadata filesystem identities. The primary user checkout is never populated, reset, checked out or cleaned by adoption. Shared author/transport bindings remain unchanged.
- A publication reservation is immutable and exclusive across every bot and item in the same repository. Inspection and signed-publication verification read `record.publicationBranch ?? record.branch` remotely. Every local checkout and compare-and-swap continues to use `record.branch`.
- Only already promoted commit objects enter adoption. Code out owns quarantine, object validation, transfer limits and the exact fetched result. Adoption additionally reuses code out's `nameNotAllowedHere` and `firstRedirectedFolder` checks before materialization. Gitlinks and unsupported tree entries refuse materialization.
- The result must descend from both the recorded checkout base and its current head. Replace refs are disabled. A signed-publication rewrite therefore cannot be overwritten by an old unsigned space result. After such a rewrite, the coordinator must retain that published head or establish a separately authorized space history that descends from it.
- A schema-checked `adopting` record with `{ fromSha, resultSha, resultRef }` is atomically persisted before changing files, index or branch. Existing version-1 ready records remain readable without conversion. Only `adopting` carries this intent; it is removed when the owner records `ready` again.
- Git's guarded `checkout --detach --no-overwrite-ignore` updates files and index and temporarily detaches HEAD at the result. A compare-and-swap then moves the owned bot branch and reattaches HEAD. No merge, hard reset, forced checkout or project setup command runs. Hooks, fsmonitor, lazy fetching, recursive submodules and all configured clean/smudge/process filters are disabled at the Git boundary. Imported `.gitattributes` cannot select a configured host program.
- Status reads use the same filter exclusion and optional index writes are disabled. Adoption refuses assume-unchanged and skip-worktree entries, staged/unstaged edits and untracked/ignored files. Native checkout also refuses conflicting user data arriving after admission, including ignored files.
- Restart may continue an unchanged clean old tree, finish the branch CAS after a fully materialized result index, or finalize a clean result already at the branch. A partial tree, changed head, changed ownership or new local data produces a needs-you error and retains the intent and files. It never repairs an ambiguous checkout with a reset.
- Create, ordinary inspect, publication adoption and cleanup cannot treat `adopting` as ready. Retrying the same result reconciles its original intent; another result cannot replace it. A complete adoption leaves the index and working tree matching the exact published branch candidate, so existing `readBotGitSnapshot` branch checks succeed.
- The private lock excludes cooperating bot owners. It is not a filesystem transaction against external editors modifying files during a native Git command. Git's native refusal, CAS and final dirty checks bound that remaining race; ambiguous work is retained for attention. Records support process restart, with no power-loss durability claim.

## Decisions

### Why native session ownership has its own descriptor

A native work root has no legacy item or effects ledger. A session-keyed record
can reuse the existing checkout verifier and guarded Git materializer without
inventing an item or acquiring item publication authority. The separate namespace
keeps legacy formats and migration paths unchanged.
Native transfer likewise has its own `native-bot-checkout` descriptor and
receiver dependency, so an item lookup cannot stand in for native ownership.

### Why native adoption requires application admission under the checkout lock

The private descriptor attributes a local checkout but cannot prove a current
project grant or captured Space in the application session owner. Requiring the
application check on each locked attempt keeps a queued or restarted adoption
from relying on earlier access, while leaving session policy in its existing
owner. Sharing materialization with legacy adoption preserves one recovery and
CAS protocol without inheriting the legacy global promoted-ref compatibility path.

### Why native population retains an unfinished checkout

The generic detached-worktree helper forcibly removes a checkout when population
fails. Native creation captures its filesystem identities before guarded checkout
and retains its preparing record and local files on failure, because local data
can arrive between allocation and population. The existing `createBotCheckoutGit`
supplies filter exclusion; the fixed checkout command refuses to overwrite
untracked or ignored data. Its base is an existing local commit, so it preserves
ordinary gitlinks without taking isolated adoption's imported-tree restrictions.

### Why checkout mechanics have separate typed owners

The lifecycle composes a private descriptor store, publication reservation owner,
snapshot verifier and adoption owner. Each owns its existing checks and operation
ordering; none replaces the Git, transfer or credential contracts it consumes.
Stored schemas retain version 1 and their original field order. Reservation
projection preserves that order when comparing the captured fixed owner fields.
The descriptor schema guarantees an adoption intent in the adopting state; its
typed accessor exposes that invariant without weakening the stored schema.
Imports and public re-exports retain `.js` paths for source loading and Node output.

The disposable-module test loader strips the actual TypeScript owners and links
their emitted copies together. Mutation consumers select the module owning each
check, so a moved check is still exercised through the production constructor.
`production-worktree-module.test.js` also creates a checkout through this emitted
graph without removing any protection.

### Why snapshot readers leave admission with their callers

`readCheckoutSnapshot` and `readRegressionFiles` inspect commit data only.
Their callers own current admission, checkout locking and stability checks;
candidate test-file recognition cannot establish executed red/green proof.

### Why publication reservations precede the private owner projection

An owner-first write could lose repository exclusivity if the process stops before the reservation commits. Reserving first spends the remote name and lets the exact same owner finish the additive write after restart. Retaining reservations after cleanup prevents another item from claiming that publication's history.

### Why native and item reservations share version 1 and one lock

An additive strict native owner shape preserves existing item records while
letting the existing repository registry enforce branch exclusion for both kinds.
A separate registry would let an item and session claim the same remote name.
Native provider identity is captured separately from local checkout identity,
so binding publication cannot reassign filesystem ownership.

### Why the local branch keeps its original ownership name

The checkout's branch, path and filesystem identities already authorize local adoption and deletion together. A separate remote name permits repository naming rules without changing that local authority. The caller's item snapshot remains a projection of the private binding.

### Why guarded checkout follows code-out promotion

The result already consists of validated Git objects. Guarded checkout preserves its commit history and refuses conflicting local work while materializing its index and files. Its explicit `--no-overwrite-ignore` is required because a two-tree `read-tree -m -u` overwrote an ignored file arriving after admission in the regression fixture. A branch-only update would leave a dirty old checkout, and a hard reset could erase newer local data.

### Why adoption keeps its own durable intent

Code out's result ref proves what arrived, while the bot checkout has a separate materialization lifecycle. The intent preserves the exact old/result pair so restart can distinguish a complete index from an interrupted write without guessing from dirty files.

### Why separated adoption names its Space

Linked Bot checkouts share a repository's refs. A result promoted for one Space
therefore cannot establish another Space's source binding. The owner-observed
Space ID selects one transfer sidecar and one result ref, and the private
checkout owner supplies the expected source for both admission and restart.

### Why host filters are disabled for reads too

Status and read-back can invoke clean filters selected by imported attributes. The same exclusion used for materialization keeps those checks from executing project-selected host programs.

## Source boundaries and validation

- `spaces/journey.js`, `previewApply`, delegates export to code out before returning the result.
- `spaces/code-out.js`, `bringCodeOut`, checks and promotes the exact object; `nameNotAllowedHere` and `firstRedirectedFolder` own host path safety.
- `spaces/host-git.js` and `code-transfer.js` own transfer command/environment and hook/fsmonitor restrictions.
- `git/service.js`, `buildWorktreePopulateCommand`, establishes the existing configured-filter exclusion pattern. Initial bot creation continues to use its safe detached population.
- `bots/services/git.js`, `readBotGitSnapshot`, verifies that publication's exact head still names the bot branch.

`production-isolated.test.js` drives real Git and the actual code-in snapshot/code-out quarantine owners against a local upload-pack stand-in. It covers exact files/index/head, server-observed proof commits, publication snapshot admission, live filter positive controls, durable interruption, partial-write retention, hidden index edits and ancestry/promoted-result refusal. The module driver and sensitivity driver report their controlled boundary explicitly. These checks establish host adoption behavior, not Docker isolation, live provider signing/publication, or live model execution.

`production-worktrees.test.js` drives real temporary checkout owners with controlled provider responses. Its publication cases cover exact API returns, immutable replay, concurrent same-repository conflicts, preexisting same-SHA refusal, interrupted owner writes, private linkage validation and retained removing/removed ownership. Run only this file with `bun run test server/lib/bots/production-worktrees.test.js` from `packages/web`. It establishes private reservation and local checkout behavior; live repository rules, provider publication and coordinator projection wiring require their owning integration checks.

`production-worktree-publication-native.test.js` exercises emitted native and
legacy owners against one disposable local repository and controlled provider
read ports. It covers mixed version-1 records, cross-kind exclusion, concurrent
binding, replay after registry/owner persistence interruptions, current admission,
identity/destination mismatches and default/existing-remote refusals. Run it with
`bun run test -- server/lib/bots/production-worktree-publication-native.test.js --maxWorkers=1`
from `packages/web`. It proves reservation behavior, with no provider mutation or
mounted application-admission claim.

`native-work-publication-reservation.test.js` uses the emitted private native
checkout owner, real selected-identity store and actual service context with a
controlled loopback provider. Disposable Git fixtures cover selected revision,
repository target, retained staged/unstaged/untracked primary data, current
grants and work ownership, required controlled history admission, changed
selection/revision/destination, replay and provider failures. These tests make
no production history-admission, provider mutation or mounted capability claim.
Sensitivity cases remove history admission, exact publication access and current
identity selection in disposable adapter copies. The refusal assertions must
fail against those copies and pass against the unchanged adapter.
Run from `packages/web` with
`bun run test -- server/lib/bots/native-work-publication-reservation.test.js --maxWorkers=1`.

`production-worktree-module.test-adoption.test.js` drives emitted checkout owners
with already promoted ordinary commits in disposable local repositories. It owns
native adoption, current locked admission, project/source/ref mismatches,
interrupted persistence and reopening, alongside legacy adoption compatibility
and primary staged/unstaged/untracked preservation. Run only this suite with
`bun run test -- server/lib/bots/production-worktree-module.test-adoption.test.js --maxWorkers=1`
from `packages/web`. Its sidecars and promotion refs are fixtures at the transfer
boundary; it makes no transfer, container isolation or mounted admission claim.

Run the focused suite with `bun run test server/lib/bots/production-isolated.test.js` from `packages/web`. From the repository root, `node packages/web/server/lib/bots/production-isolated.driver.mjs` exercises adoption, actual isolated-proof program execution in the local source stand-in, publication snapshot validation and cleanup. `node packages/web/server/lib/bots/production-isolated-mutation.driver.mjs` removes filter exclusion, durable intent, ignored-file refusal and current-head ancestry in disposable module copies and requires each behavioral probe to turn red before rerunning the original probes.
