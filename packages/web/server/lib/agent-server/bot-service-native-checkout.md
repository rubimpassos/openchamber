# Private native Bot checkout port

## Ownership

`createAgentBotNativeCheckouts(upstream, admission)` returns private `create` and
`resolve` callbacks for a future split work placement owner. No application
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

## Validation

Run from the repository root:

```sh
GIT_MASTER=1 bun run --cwd packages/web test server/lib/agent-server/bot-service-native-checkout.test.js --maxWorkers 1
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

Admission in this fixture is controlled. The parent owns production current-work
admission, compiler checks and application integration. These tests establish no
model inference, account permissions, Docker isolation, publication or merge.

Web, Electron, hosted mobile and Capacitor keep their current split work behavior;
this port is unmounted in each. VS Code has no Bot backend.
