# Private native work proof

## Ownership

`createNativeWorkProof` in `native-work-proof.ts` returns the private
`NativeWorkProofOperation(sessionId)`. Its only invocation argument is a recorded
work root. Trusted constructor dependencies supply the existing correction
operation, native checkout owner, current application admission and Spaces host.
`chat-sessions.ts` composes it beside correction using the same native checkout
owner and admission object. `createBotsHost` exposes
`proveNativeWork(sessionId): ReturnType<NativeWorkProofOperation>` only on its
private in-process object, outside the public `runtime` API, routes and tools.
The operation runs an explicitly configured ordinary repository regression test
in the captured disposable Space. It adds no route, tool, command port, host
execution path, checkpoint authoring or publication capability.

The returned correction receipt and snapshot retain their existing shapes.
`execution` names the admitted Space and directory, `configuration` retains the
current Bot proof command and original arguments, and `proof` follows the existing
absent or executed proof contract. The executed result carries both commit SHAs,
expanded arguments and process exit codes. This return value is evidence only.
Publication owners must perform their own current admission.

The exact return contract is:

```ts
type NativeWorkProofResult = {
  readonly resultSha: string;
  readonly association: { spaceId: string; source: NativeBotCheckoutSource };
  readonly snapshot: CheckoutSnapshot;
  readonly execution: { readonly spaceId: string; readonly directory: string };
  readonly configuration: Readonly<{ command: string; args: string[] }> | null;
  readonly proof:
    | { readonly status: 'absent'; readonly reason: string }
    | {
      status: 'passed' | 'failed' | 'inconclusive';
      testSha: string; fixSha: string; command: string; args: string[];
      testExitCode: number | null; fixExitCode: number | null; reason?: string;
    };
};
```

## Invariants

- `NativeWorkProofAdmission.withCurrent` supplies the exact private work and
  placement records under the work owner's lock on every read. It also supplies
  the required `proof` field from the current authoritative Bot definition, using
  `undefined` when that Bot has no proof configuration.
  `work.withCorrectionAdmission` now projects `proof: bot.proof` from its existing
  `projectFor` definition read while still holding the work owner lock. Correction
  ignores that additional projection. Proof performs no second unlocked
  definition lookup; display metadata and Space responses supply no authority.
- Current admission requires local mode, an enabled Bot with `pr` or `merge`
  access, the exact work root and its ready native checkout capture. Auxiliary
  sessions, project-backed captures and changed associations refuse.
- Correction owns export and adoption. Native resolution checks the captured
  source directory, and native inspection rechecks registered project membership,
  checkout attribution, clean state and current admission under its own lock.
  The entire observed snapshot must equal correction's checked snapshot, and
  its HEAD must equal the adopted result SHA.
- A configured proof needs distinct existing regression and fix commits with
  test files from that snapshot. The fix must equal the adopted HEAD. Missing
  configuration or missing checkpoints returns the legacy explicit `absent`
  result. No checkpoint is synthesized.
- Before execution, current Space listing must report the exact captured
  project, directory and ordinary purpose, running state, usable access, its
  captured provider grant and no reported damage or failure. Manager verification
  must succeed. The application binding and proof configuration are rechecked
  after those reads.
- Only `createIsolatedProofExecutor` sends the existing fixed bounded program
  through the captured host's `manager.exec`. The configured command runs on its
  detached regression and fix snapshots there. No host runner is available.
  Returned expanded arguments must match configuration and checked test files.
- Inspection, current configuration and Space admission run again after proof.
  Access loss, changed placement or configuration, a stale checkout or a revoked
  Space grant prevents any passed result from being returned.
- Failure leaves correction's durable candidate and captured placement intact.
  The shared program owns temporary proof checkout cleanup. A later invocation
  uses correction's existing candidate recovery and fresh admission; this module
  keeps no cache, effects ledger or persisted proof format.
- Web and Electron can compose this same private server operation. Hosted and
  Capacitor clients would use their server. Separated execution remains refused,
  and VS Code has no Bots backend.
- Construction performs no proof. Only an explicit in-process invocation runs
  one proof through the existing operation and shared executor. The composition
  creates no native checkout owner in separated mode and returns
  `BOT_NATIVE_PROOF_UNAVAILABLE` there.

## Decisions

### Why proof configuration travels through correction admission

The work owner already reads the current private Bot definition under its root
lock. Projecting its proof configuration through that same callback preserves
one authoritative read and avoids an independent definition lookup or metadata
projection. Correction and proof share that admission and native checkout owner.

### Why inspection and admission surround the bounded proof

Keeping the work lock across repository execution would delay access changes.
Fresh reads before and after execution instead reject evidence whose current
snapshot, configuration or grant no longer matches. Checkout inspection's
callbacks read application state only, avoiding recursive checkout resolution.

### Why proof reuses the captured Space program

The existing executor owns detached snapshots, process limits, result parsing
and cleanup. Reusing it preserves ordinary isolated proof behavior and supplies
no generic host or external execution facility. A Space result cannot authorize
publication or replace current application state.

## Validation

Run from `packages/web`:

```sh
GIT_MASTER=1 bun run test -- server/lib/bots/native-work-proof.test.js --maxWorkers=1
GIT_MASTER=1 bun run test -- server/lib/bots/native-work-proof.host.test.js --maxWorkers=1
```

The fixture composes real correction, native adoption and inspection, local Git
transfer and the shared proof executor. Its controlled exec peer maps only the
captured Space directory to a disposable calculator repository. The configured
Node test observes the exact regression commit returning the wrong sum and the
exact fix returning the correct sum. Execution observations identify both
detached checkouts; primary files and index remain unchanged.

Ordinary cases cover missing configuration and checkpoints, an unavailable
executable or Space, stale HEAD, changed binding or configuration and lost grants
or project access. Disposable module copies remove snapshot association,
configuration equality, argument association and final Space admission separately, requiring the
ordinary assertion to fail and then pass with the original module.

The host fixture invokes `createBotsHost().proveNativeWork` using real stored work,
placement and Bot definition owners. A definition change after export supplies
the command arguments used for proof; a change before proof returns invalidates
its result. The ordinary positive case observes the exact calculator commits and
one proof execution, retains primary files/index and verifies the method is
absent from the public runtime API. Missing work and read-only access refuse
before export or proof.

These tests establish private composition and local process/Git behavior.
The exec peer runs locally and establishes no container-isolation guarantee.
The parent owns broad compiler and Docker validation. Native checkpoint
authoring, a mounted user entrypoint, judgment and publication remain outside
this operation.
