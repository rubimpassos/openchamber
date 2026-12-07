# Split native correction backend

## Ownership

`createSplitNativeWorkCorrectionBackend` implements the
existing `NativeWorkCorrectionBackend`. It composes the private Agent native
checkout adapter with an injected bounded transfer snapshot reader. It owns
capture correlation across those operations, never work-session admission,
checkpoint phases, correction intents, export or publication.

Its required options are:

```ts
type NativeWorkCorrectionSplitOptions = {
  readonly upstream: BotUpstream;
  readonly captureCurrent: NativeWorkCorrectionBackend['captureCurrent'];
  readonly readSnapshot: ReturnType<typeof createAgentSnapshotReader>;
};
```

`captureCurrent` is supplied by the private server composition. It must
independently admit the enabled Bot's own current `pr`/`merge` grant, registered
project, exact native work root and ready split placement before returning the
full `{ project, owner, sourceDirectory, spacePath, association }` capture.
The backend parses and freezes that result, requires its session ID to equal
the requested root, and checks source/project/owner agreement.

The parent can construct the bounded reader with
`createAgentSnapshotReader({ upstream, dataDir, place: null })`, using the
front door's own data directory and existing authenticated Agent upstream.
The reader requires only `Pick<AgentUpstream, 'request'>` from that upstream.
The factory returns only `(input: TransferRequest) => Promise<SnapshotMetadata>`.
It delegates to the existing `agentTransfer(...).snapshot(input, false)`, freezes
the selected source before awaiting HTTP and reuses the existing metadata byte/
time limits, parser, source/directory/ref and migration checks. It creates no
mirror and adds no route, parser or transfer implementation. Native missing
sidecars refuse instead of creating or resnapshotting a source.

The ledger is constructed separately with exactly
`{ dataDir, backend, exportResult?, exportCheckpoint? }`. Its types
exclude local `admission` and `checkouts` from that branch. The parent owns
translation of the actual split work-session admission and journey exports.
`chat-sessions.ts` mounts this backend with `work.captureCurrent` and the bounded
reader when both split upstream and Space placement exist. It omits ordinary
export, retaining only checkpoint authoring and sealed version-2 adoption.
Fresh correction and retained version-1 records refuse intact. Local admission
and explicitly supplied ordinary-export backend behavior remain unchanged.

## Invariants

- `resolve(capture)` calls the existing read-only native resolve, requires both
  the exact captured directory and native source, then rechecks the full current
  capture. Null, an unrelated path or a failed read grants no replacement.
- `readStart(capture)` checks current admission before and after the injected
  read. It requires the captured source, exact source directory and that Space's
  fixed start ref before returning the parsed start SHA. The reader's existing
  authenticated snapshot GET supplies the metadata; the web never opens an Agent
  path.
- `verifyCheckpoint` projects only project/owner and the immutable
  Space/start/regression/result/parent capture into `readCheckpoint`. Existing
  Agent evidence owns pins, actual parent and regression-file policy.
- `inspect` and `adoptIsolated` are separate admitted calls to the existing
  adapter. Their associated replies remain checked there. Adoption never
  pre-resolves: an interrupted native intent must reach its existing adoption
  owner and lock.
- Evidence, inspection and adoption require the ledger's callback. An
  operation-scoped adapter closure checks the full independent current capture,
  including `sourceDirectory` and `spacePath`, then calls ledger admission before
  dispatch and after the checked receipt. Neither callback takes the correction
  ledger lock. The parent must not make its independent admission callback
  recursively enter that ledger.
- Captures are parsed before awaits. Caller mutation cannot retarget an
  in-flight read or write. Existing transport and owner failures propagate
  unchanged; no local filesystem fallback, retry, re-export, inferred adoption
  success, alternate candidate or duplicate receipt exists.
- The ledger retains its serialized phase, unsettled export state and exact
  candidate. The Agent retains its adoption intent. A refused post-write
  admission does not roll back a completed adoption; only a newly admitted exact
  retry can resume that retained intent or ready receipt.

## Decisions

### Why snapshot reading is an injected existing port

The transfer adapter already owns bounded authenticated metadata and native
sidecar correlation. Exposing its existing read-only operation avoids a second
HTTP/parser implementation and keeps transfer lifecycle out of the correction
backend.

### Why current capture is checked around each operation

Checkout RPC fields intentionally omit the web-owned source directory and Space
execution path. Closing over the full parsed capture preserves those exact
associations without sending them as filesystem authority or copying the
ledger's admission state.

### Why adoption has no preliminary resolution

The existing native resolver refuses an `adopting` descriptor. Calling it first
would prevent the established adoption owner from resuming that exact persisted
intent after an interrupted write or response loss.

## Validation and readiness

`native-work-correction-split.test.js` composes the existing ledger, real
disposable calculator, checkpoint transfer, authenticated loopback native RPC
and bounded snapshot read. It covers regression, fix, adoption and retained
inspection without a replacement export. Additional cases cover complete capture
replacement, exact resolve and snapshot association, required admission,
unchanged failure semantics, frozen inputs and interrupted-intent adoption.
A disposable backend copy removes full capture equality; the same refusal must
fail then pass with the original.

`../spaces/agent-snapshot-reader.test.js` exercises native reads, source/directory/
Space correlation, frozen source and absent/lost sidecar refusal. A disposable
copy changes the read to snapshot creation: the same absent-sidecar refusal must
fail and an actual new sidecar must appear, then the original read must refuse.

```sh
GIT_MASTER=1 bun run --cwd packages/web test -- server/lib/spaces/agent-snapshot-reader.test.js --maxWorkers=1
GIT_MASTER=1 bun run --cwd packages/web test -- server/lib/bots/native-work-correction-split.test.js --maxWorkers=1
```

Web, Electron, hosted mobile and Capacitor share this server composition.
VS Code has no Bots/Spaces backend. These local Git/HTTP and controlled exec
checks establish no Docker isolation or separated-account production runtime.
`native-work-checkpoints.split-host.test.js` covers actual split work admission,
journey mounting, exact sealed recovery and settled inbox replay with these
controlled peers. Real Space lifecycle/runtime and combined compiler/build gates
remain with the parent integration.
