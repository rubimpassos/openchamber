# Native checkout inspection

## Ownership

`production-worktree-snapshot.ts` exports the private data reader
`readCheckoutSnapshot(directory, { baseSha, baseBranch, remoteSha }): Promise<CheckoutSnapshot>`.
It owns the existing merge-base, bounded binary diff, rename-aware changes and
first-parent tests-only/fix candidate calculation. It runs fixed local Git reads
through `botGit`, never repository code. Remote identity/base selection and signed
acceptance remain in the legacy orchestration.
Its private `readRegressionFiles(directory, { testSha, fixSha, parentSha? })`
reader supplies the same candidate criteria to ordered native checkpoint
admission. An explicit parent, when supplied by that owner, must match the
regression commit's sole parent. Every changed path must be test-named, at least
one changed test must survive, and surviving files must be identical at the fix.
Literal pathspecs preserve those comparisons for every accepted test filename.

`createNativeCheckoutOwner` exposes the private typed operation
`inspect(request: NativeCheckoutRequest, admission: NativeCheckoutInspectionAdmission): Promise<CheckoutSnapshot>`.
Admission provides `readSettings` for current registered canonical project
membership and `assertCurrent(request)` for application-owned current project
access and exact private native session ownership. The callback receives a frozen
copy of the project and owner request, under the native owner's existing session
lock. It runs before inspection and before final verification.

## Invariants

- The reader supplies data only. `testSha`, `fixSha` and `testFiles` are candidates,
  never red/green evidence. The actual proof runner remains separate.
- Legacy inspection retains its original lock, ready check, cleanliness checks,
  identity/base resolution, final ownership verification and HEAD comparison.
- Native inspection uses the verified binding's captured original `baseSha`
  and `baseBranch`, with `remoteSha: null`, even when the primary branch advances.
- Missing, preparing or adopting native records refuse inspection. A caller
  supplied directory or projected checkout binding cannot grant ownership.
- Both reads verify current registered project membership, exact owner and
  filesystem/topology attribution, clean staged/unstaged/untracked/ignored state
  and absence of hidden index flags. The final binding must equal the initial
  binding, and both observed heads must equal the snapshot head.
- Failure returns no evidence and leaves files, index, refs and descriptors
  untouched. A new attempt requires fresh admission and complete verification.

## Decisions

### Why native inspection runs inside the existing owner lock

Inspection reuses private `locked`, `read` and `verify` directly, avoiding a
recursive call to the locking `resolve`. An unlocked resolve/read/resolve sequence
would allow cooperating adoption during history inspection. The existing lock
excludes cooperating owners; external edits still require final ownership,
cleanliness, index and HEAD checks. Comparing the initial HEAD too detects side
advancement before the shared reader captures its own head.

The focused fixture calls native owner inspection against disposable local Git
checkouts. It covers separate test/fix commits, a primary branch advance, changed
regression candidates, lock exclusion, frozen current admission, denied/revoked
access, unregistered/mismatched/missing owners, incomplete states, dirty/ignored
files, hidden index flags and changes during inspection. Legacy snapshot shape
and dirty refusal retain their own fixture. No network, provider, repository test
execution or proof-runner integration runs in this fixture.

Run from `packages/web`:

```sh
bun run test -- server/lib/bots/native-checkout-inspection.test.js --maxWorkers=1
```
