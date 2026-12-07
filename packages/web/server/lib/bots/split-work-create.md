# Private split work creation

## Ownership

`createSplitBotWorkCreate({ upstream, work, results, isSpaceSession })` supplies the `create`
callback for `createOwnerBotMainCreate`. It is an unmounted composition unit.
The consumer holds its current-main lock and persists the exact call receipt
before invoking it. The callback creates no mapping, inbox, session service,
queue, listener or lifecycle loop.

`work.prepareSplitMainCreation(request, project, isolated)` is the explicit private entry
into the existing work owner. It shares the ordinary creation policy, placement,
durable work binding, purpose and lead instruction installation, native identity
verification and permission refresh. Ordinary control and native admission retain
their existing split-mode refusal.

`work-session-creation.ts` owns the shared preparation policy and native
permissions. `split-work-native.ts` owns the captured native sequence used by
initial Space roots and private auxiliaries. Both consumers call the existing
`createNativeSession`, `createPromptDispatch` and result registration owners.
The private host selects this auxiliary consumer through its existing work inbox
pull and reconnect recovery methods. The local callback remains unchanged.

For isolated work the callback calls authenticated `session-select` for the registered project.
The existing placement owner checks the selected provider against configured
Space access, captures the Space before provisioning and supplies its backend.
`createNativeSession` owns native creation and the first prompt, dispatched by
`createPromptDispatch`. Snippet expansion and knowledge synchronization use the
existing routes in that captured Space. No project files or OpenCode instance on
the front door supply those operations.

For non-isolated work, `split-agent-work-create.ts` supplies the existing private
`createAgentBotNativeWork` adapter with the work owner's exact allocation,
current-main association and current project admission. The adapter uses the
authenticated `native-work-create` operation. Selection, expansion, read-only
permissions, native creation and initial dispatch remain agent-owned.
`isSpaceSession` is a required owner placement lookup, with no default.

## Invariants

- The current private main, enabled Bot, unique setup and work registrations,
  current project grants and unchanged registered work path are required before
  selection, placement, binding and dispatch. Creation captures the current
  isolation policy and refuses a later change in either direction. It selects
  one path before execution; failure cannot select the other. In a Space,
  `read` uses the project source; `pr` and `merge` require the existing agent native
  checkout port. Non-Space work retains the agent's read-only profile even with
  a stronger project grant.
- The ordinary placement owner retains provider and Space identity. Every
  execution request repeats current main/project admission, cancellation and
  placement readiness checks. Permission refresh precedes the native selection
  writes. A grant revoked during those writes or knowledge synchronization stops
  the prompt.
- Work identity is allocated by the existing owner. For Space work the placement record retains
  that root identity and exact main capture before checkout allocation and
  provisioning; the work binding is persisted before native creation. A root in
  the active creation call may precede its native session. Acknowledgement clears
  that exception, and the creation callback always releases it on exit. No
  durable allocating flag can bypass session admission after a failure or restart.
  A missing or archived established session refuses checkout resolution.
  The first prompt uses `msg_<allocated session suffix>` and
  stays on the plain-prompt path, including slash text.
- Root work has no native parent or operator-child link. Its private binding and
  automation metadata name the requesting main. The same existing purpose and
  work-lead instruction entries precede the first Space prompt. The agent knowledge
  runtime supplies lead guidance; its current Bot purpose reader remains required.
- Only a confirmed prompt registers with `dispatch-results`, using its requesting
  main, allocated work ID, dispatch time and null initial idle baseline.
  Registration failure returns `resultDelivery: not-scheduled` and preserves
  running work. Missing prompt acknowledgement returns the native undispatched
  result and prompt error without registration.
- Non-Space allocation is retained in `work-session-agent-allocations` under the
  actual work-session owner lock before RPC. It records the exact request,
  registered project and owner-allocated root ID, without guessing an execution
  directory. The registered project is projected to its ID and path; registry
  display fields do not enter the strict allocation receipt.
  Only an acknowledged result writes `work-sessions`: `directory`
  is the agent's canonical result, while `agent.projectDirectory` retains the
  admitted registry path. Space and agent associations are mutually exclusive.
  The consumer already holds the main lock; this path never reacquires it.
- Agent creation registers with the dedicated split collector through the same
  confirmed-dispatch path. Registration remains under the existing creation
  lock and performs only current owner reads and the durable collector write;
  later source reads acquire current-main admission separately. Missing source
  transport or unavailable main reads report `not-scheduled`. The exact-call
  settlement retains that outcome without re-registering on replay.
  `dispatchBackend` still refuses known agent bindings; the split owner supplies
  the [authenticated agent source](split-agent-result-source.md) independently.
  Ordinary control, inference and local listing cannot consume those bindings.
- The strict main-create result schema owns outgoing fields. Partial callback or
  prompt failure remains an uncertain result in the consumer receipt. Lost create
  or provisioning responses retain the existing work or placement capture.
  Reconstruction settles retained receipts without allocating or prompting again.
  There is no cleanup that deletes an uncertain allocation and no host fallback.
- A private work inbox request can create an `ownWork` auxiliary only for its
  exact recorded Space root. Current-main, root archive state, project registration,
  Bot grants, provider approval and placement are checked before inbox reads and
  before native operations. Its project and execution directory come from the
  root binding; placement reuse cannot allocate another Space. Native creation
  installs the real operator-child metadata, pre-prompt note and question/secret
  denials. Child metadata supplies no creation authority.
- When an auxiliary omits its model, the owner reads the parent's current native
  selection in the captured Space. It carries the parent's variant with the
  inherited model and uses the parent's agent when the request omits it, with
  OpenCode's `default` variant sentinel treated as no named effort. Explicit
  selections still pass through the catalog and current Space provider checks.
- Creation admission finishes before taking the newly allocated session's owner
  lock. No work lock spans current-main admission or checkout resolution.
- The unmounted private `work.captureCurrent(sessionId)` returns the typed native
  correction capture under the existing work owner lock. It requires the durable
  root binding, ready native placement, exact current registration, current main
  mapping, `pr` or `merge` access and the placement owner's live root verification.
  It never permits the in-progress creation exception. Local correction/proof
  admission and artifact read admission keep their separate contracts.
  `work.captureProofCurrent(sessionId)` uses that same locked admission and returns
  `{ capture, configuration, providerID }` for the private proof consumer.
  Configuration is a detached copy of the proof configuration from the Bot
  returned by the final permission recheck, or null. The provider comes from the
  captured placement, independently of the requesting main's model selection.
- Auxiliary creation shares the existing work-session-delegation receipt.
  A retained settlement replays after a lost response or restart. A receipt
  without a confirmed outcome refuses another create; uncertain native sessions
  remain recorded. An unavailable Space can prevent settlement after a refused
  prompt, so reconnect settles the retained reply once admission returns.

## Decisions

### Why expansion runs through the captured Space

The synchronous snippet expander reads its runtime's filesystem. Calling it on the
front door would read the wrong account and project. The existing Space expansion
route supplies its result to the shared prompt dispatcher. Knowledge remains
execution-owned through its existing synchronization route.

### Why initial creation uses the native dispatcher

The ordinary send service treats `messageId` as an admission operation ID. It
does not supply the native dispatcher's `initialMessageId`, which fixes the
initial queued message ID and keeps slash text plain. The creation core and
dispatcher preserve both contracts without another session creation flow.

### Why the work owner reapplies purpose immediately before prompting

The child's knowledge runtime has no private front-door Bot association and can
remove the Bot purpose while synchronizing unrelated context. The captured
transport calls the existing creation callback again before the initial prompt
to restore current purpose and work guidance. Failure retains the created session
and stops dispatch. These instruction writes remain owned by the work module.

### Why split correction allocation uses durable placement ownership

The private split lifecycle supplies `createAgentBotNativeCheckouts` with current
admission reconstructed from the existing placement and work records. No create
closure or second checkout registry supplies ownership after restart. The agent
alone resolves registered IDs and accesses its checkout. Non-Space initial
creation has a separate agent allocation and binding; it confers no checkout
authority.

### Why correction capture reads the current main mapping under work ownership

Main creation already takes main ownership before work ownership. Capture uses
the existing non-locking `mainFor` mapping through `assertSplitNativeCheckout`,
which reads the durable placement and verifies the live root with
`assertSplitNativeSession`. Taking current-main ownership here would invert that
order. Capture performs no checkout resolution or adoption, so a retained
adoption intent does not need to resolve ready before recovery can capture it.
The placement capture read takes only its record lock, not its allocation owner
lock. A refusal leaves all existing records and checkout state intact.
`assertSplitNativeCheckout` returns the Bot it just admitted after live root
verification. Proof capture uses that result because the earlier registry read
may precede a configuration change during verification; a later unlocked lookup
would separate configuration from the admission that authorized it. Correction
capture projects only the original stable correction shape from this same
admission. Capturing either shape performs no proof execution.

### Why allocation and the canonical work binding are separate

The agent resolves symlink registrations before creating the session. The front
door cannot know that canonical address before RPC. Retaining the allocation
first preserves the original ID across uncertainty; writing the binding only
from an acknowledged reply avoids recording the registration path as an
execution address. Failed creation or binding persistence retains the allocation
and the consumer's uncertain receipt, with no replay or inferred adoption.

### Why omitted auxiliary model selection comes from the parent

Agent project defaults can name a provider the captured Space cannot use. The
parent's native selection already describes where that conversation runs.
Current placement admission still checks the selected provider.

OpenCode stores the `default` variant sentinel on sessions without a named
effort, and the main-create receipt and UI treat that string as no named
effort. Inheriting it as an explicit request would fail the catalog variant
check, so only a named parent variant is inherited; the sentinel means the
auxiliary runs on the parent's model and agent without a named effort.

### Why auxiliary follow uses private ownership

Native metadata comes from the Space and can be absent after reload, so the
collector's ownWork link comes from the exact private auxiliary binding after
both native addresses are checked. Forwarding the child's link could redirect
delivery or change a work root's single-result lifetime.

### Why work delivery normalizes admission failures

The shared collector treats native synthetic 404 and 409 as terminal outcomes.
Owner admission can refuse with those same statuses, so the work receiver
normalizes its failures to 503 and handles native same-ID 409 separately.
Otherwise a refused wake can advance the cursor without delivering a message.
The captured Space transport throws before the SDK receives the response, so
that native 409 is recognized through the SDK error's `BotSpaceHttpError` cause.

## Integration and evidence

### Private auxiliary result delivery

`split-results.ts` admits an auxiliary source only through its exact private
binding and recorded parent work root. Bot, main, project, directory and captured
Space must match both records. Native reads independently verify both addresses
and reject native parentage. Each source operation repeats private scope,
current registration/grants and placement checks. Child metadata is discarded.

The existing collector receives ownWork lineage from the private auxiliary
binding. Its ordinary follower cursor reports each later completed turn and
stops when the native auxiliary is archived. Metadata omitted by the child
cannot remove or redirect that private association. Split takeover remains
unavailable. Work roots retain their existing single-result lifetime.

The separate work-root receiver accepts only that root's privately recorded
auxiliary. Archive reads verify the native root; an archived root records the
message with `resume: false` and performs no inference admission or profile
write. A waking send calls the host-supplied existing private work admission
port to refresh the current profile, then checks association, grants and native
archive state again. Main receivers retain their separate existing owner.
No source backend receives delivery authority through the collector resolver.

The existing dispatch ledger owns pending entries, followed-turn cursors and
stable message IDs. A lost reply replays the same ID; only the native synthetic
409 for that ID acknowledges it. Admission failures, including a scope refusal
whose original status is 409, remain unavailable with status 503 and retain the
entry. Registration failure still reports `resultDelivery: not-scheduled` for
running work. Earlier settled not-scheduled creation receipts remain immutable
and are not re-registered on replay.

Auxiliary reads and work receivers use the placement owner's private `results`
transport after the existing ready split capture and live Space checks. It
does not resolve an active source checkout, so a correction root can receive
while archived. Waking delivery still uses normal dispatch admission, including
checkout ownership. If the auxiliary becomes archived during that admission,
the receiver refuses the send and ordinary follower reconciliation removes it
without delivery.

`split-work-auxiliary.test.js` drives the real child delegate, private HTTP inbox,
host composition, preparation, native creation/dispatch and dedicated collector.
It checks a harmless calculator explanation, actual lineage and permissions,
same-Space reuse, lost settlement and reconstruction, uncertain create/prompt,
current revoked project and Space access, provider mismatch, actual auxiliary
delivery only to its work root, read-only profile refresh and independent
root-to-main delivery.

`split-work-auxiliary-results.test.js` checks followed turns with absent native
link metadata, auxiliary archive, archived receiving roots without wake, lost
synthetic response and reconstruction under the original ID, project/provider
revocation or archive during profile refresh, changed native addresses and
not-scheduled reporting when the real native work receiver is gone. A controlled
native-checkout RPC peer covers archived correction-root delivery while normal
checkout-backed dispatch remains refused; no Git or provider operation runs.
Controlled local peers provide the execution runtime;
the parent owns combined compilation and managed Docker validation.

Existing persisted formats and receipts need no migration.

Run `bun run --cwd packages/web test server/lib/bots/split-work-auxiliary.test.js --maxWorkers 1`.
Run `bun run --cwd packages/web test server/lib/bots/split-work-auxiliary-results.test.js --maxWorkers 1`.

The [host composition](host-composition.md) owns startup, reconnect, public
main discovery and trusted agent and Space event delivery. Its dedicated result
collector checks the private work association at both source and receiver.
The agent's later work tools and sends use the private dispatch admission in
[`bot-service-native-work.md`](../agent-server/bot-service-native-work.md).

| Runtime | Behavior |
|---|---|
| Web | The split host uses this owner for work started from a captured main. |
| Electron | Same server contract; no shell change. |
| Hosted mobile | Uses the connected server's split host. |
| Capacitor mobile | Uses the connected server's split host. |
| VS Code | No Bot backend. |

This is a private module and durable identity contract. Space placement records
retain their optional main capture. Work bindings accept an optional
`agent.projectDirectory`; old bindings need no conversion. The existing inbox
schema remains the process boundary. The existing work owner retains the new
allocation records indefinitely, including uncertain outcomes.

`split-work-create.test.js` composes the real owner-main-create consumer, current
main owner, authenticated agent selection/inbox/result services, work and placement
owners, native creation/dispatch and collector against controlled native and Space
peers. The child uses the real snippet expander and knowledge runtime, with no
private Bot purpose association. Temporary storage supplies the durable receipts.
It exercises successful selection, purpose, permissions, prompt and result return;
current grant loss, unsupported placement, partial allocation, uncertain native
operations, cancellation, missing acknowledgement and collector failure. These
checks establish composition behavior, without a model turn, real account,
container isolation or public UI claim.

`split-owner-agent.test.js` adds the non-Space lifecycle against the authenticated
agent service and a controlled native HTTP peer. It covers read-only permissions
under all three project access levels, canonical registration aliases, exact
settlement replay, scope loss, interrupted calls, missing acknowledgements and
failed allocation/binding writes. These cases do not run a provider turn or
exercise the public endpoint.

Run `bun run --cwd packages/web test server/lib/bots/split-owner-agent.test.js server/lib/bots/split-owner.test.js server/lib/bots/split-owner-results.test.js server/lib/bots/split-work-create.test.js --maxWorkers 1`.
The parent owns combined compiler, lifecycle and runtime validation.
