# Isolated spaces in the shared UI

## Ownership

This module owns the UI's runtime-scoped view of spaces, place choice, creation drafts, model-access checks, and lifecycle and apply orchestration. Screens consume its parsed host responses and state through `spaces-api` and `runtimeFetch`. The host owns isolation, credentials, dispatch, code transfer, filesystem changes and passkey verification; their contract lives in [the server's spaces documentation](../../../../web/server/lib/spaces/DOCUMENTATION.md), especially "The journey", "Dispatcher", "Grants", "Root spaces" and "Apply". Shared screens never call hostd or read credentials directly.

## Invariants

- Journey, provider, action, creation-request, and model-choice state belongs to one runtime. Results overtaken by a runtime switch cannot update the next runtime's state. The archive list belongs to the runtime it was read from: `space-archives.ts` drops it when the runtime key changes, in every window, and a list read started on another runtime is never kept (*Why the archive list drops itself on a runtime switch*). It stays available while the feature is off because archived chats remain.
- A failed list read preserves the last answer and remains distinguishable from an authoritative empty list. An unread provider catalog or an unanswered gatekeeper does not justify a model-access refusal. Unknown network configuration does not mean open internet, and an unread switch-off impact list remains unknown even if switching off succeeds.
- Progress events, locally added creations, and accepted grants supersede list reads that begin before them. A read that begins afterwards is authoritative again; an accepted provider grant also clears that provider's creation failure.
- Session-list marks distinguish complete, partial, stale, and unknown answers. Reconnecting a stream alone cannot establish list freshness. The sidebar includes journey-only creations immediately without treating their absent session lists as stale.
- Provider catalogs load per project before any grant dialog opens because the composer also uses them. Failed provider reads preserve known values and leave never-read projects absent.
- The host gives creation grants before announcing ready. The subsequent journey read supplies grant outcomes that progress events omit; failed grants return the waiting message to the composer. A vanished creation or a runtime reset also releases the message as failed so it cannot wait indefinitely.
- Setup commands use the worktree trust flow for shared repository commands, including reruns. A requested setup wait applies only when the host acknowledges queued commands and ends on completion, failure, interruption, or loss of the running space. Command success is not a prerequisite for sending after that wait.
- Stopped, missing, and unreachable spaces cannot answer polls or messages. The stopped-space check precedes model selection because their catalogs may be unavailable. Unknown and preparing spaces do not suppress polls; failed, missing, and unreachable spaces offer no new session because it would fail or target an empty folder.
- A missing gatekeeper cannot recover through a start or restart. An unreachable machine offers no actions unless it has left Settings, when deletion can forget the record. Applying work requires a recoverable space and a host project folder that is not known to be gone.
- Lifecycle actions serialize per space within a window. The host's list determines the resulting state even after a failed action, since a failed restart can leave a space stopped. An action failure is shown only while the action still fits the host's current state.
- Partial deletion remains a failed delete with a retry path, including deletion after an apply. Unsaved chats reopen confirmation; deleting them requires the user's explicit "Delete anyway" choice. Archive reads preserve known archived status on failure, and the server enforces archived-chat read-only access independently of this store. A `SpaceArchiveAddress` says where an archived chat lives, in the spelling of the archive list that names it; only a read of that list yields one.
- Apply defaults to a branch named from the space, warns about a working agent without blocking, and deletes afterwards only on request. A refusal that closes the changes route switches the dialog to a branch and leaves the next attempt to the user. A timed-out preview does not establish whether the changes fit; applying fetches the work again rather than reusing preview data.
- Failure paths, chat titles, setup commands and output, and journal hosts are untrusted display text. A journal host cannot trigger an action without the user. Grant and login metadata exposes no token or key; login and key grants replace each other under the provider's identity.
- The journal contains destinations and decisions without request paths, bodies, or secrets. Setup-blocked domains are candidates from the run's time span: the journal has no process identity, so an agent's concurrent request can appear too. An unknown run span produces no candidates.
- Creation progress is not monotonic through the declared step list: image download and tool preparation occur within creating, and creating can follow them again. Optional response fields retain unknown or absent meanings for older hosts; an unfamiliar Docker remedy preserves the place's own explanatory text.

### Host places and root activation

- Web, Electron, hosted mobile and Capacitor use the connected server's routes.
  VS Code has no Spaces entry point. Feature-off behavior remains unchanged.
- Missing or unknown place kinds parse as Docker for older servers. Missing or
  malformed root activation metadata never authorizes root creation.
- Automatic place choice considers isolated host users first, then Docker.
  Root requires an explicit selection even when every other place is down.
- Each root create, start and restart obtains a fresh challenge. WebAuthn uses
  required user verification, the server's rpID and only credentials approved
  for the exact current origin. A refused origin names the approved addresses.
- Shared start/restart first await the root-warning dialog mounted beside the
  existing Spaces dialogs on web, desktop and mobile. Dismissal or unmount
  cancels the operation before it requests a challenge.
- Root assertions and approval codes remain in memory. They are never persisted,
  logged or retried automatically. A cancelled ceremony sends no create/start.
- Creation sends the same request it challenged, with the server-assigned id and
  the assertion. A draft and group appear only after the create is accepted.
  Runtime changes invalidate a multi-step root operation before its next write.
- Passkey approval signs with an existing UI sign-in passkey. The response means
  awaiting terminal confirmation; only a later server list establishes approval.
  Revocation is a root terminal command, with no client mutation endpoint.
- MCP grants contain a connection id and name, without credentials or window
  URLs. They preserve unrelated model access failures and have no revoke action.
  Missing or unknown access keeps the re-grant action available.
  Docker screens never query protected MCP status or offer an MCP grant button.
- Root spaces have no isolation guarantee. Screens explicitly describe root's
  access to all files and credentials, and offer no network restriction control.

## Decisions

### Why directory routing and not an inferred space target

The `/spaces/<id>/<folder>` directory identifies the same space on both sides of the dispatcher. Directory headers are URI-encoded and marked with their encoding so server readers decode them consistently. VS Code has no isolated-spaces feature and receives no space header.

### Why lightweight runtime detection and not the desktop helper

The routing seam sits under `runtimeFetch`. Reading the bootstrap and registered runtime flags directly keeps runtime-switch dependencies out of that seam.

### Why creation-request tracking stays separate from creation orchestration

Terminal and panel readers need the pending target without loading creation dependencies. Commands wait while the target prepares and then run in the space identified by the branch chip, since running them on the host would affect the wrong machine.

### Why the draft moves on send and not on ready

Moving the draft when creation finishes changes the composer's draft directory and hides text still being typed. The pending request retains the resolved space directory until send; panel content follows that target while panel tabs remain attached to the draft's own folder. The pending promise also has a rejection handler for drafts that are never sent.

### Why running-space access comes from the journey list

The host reads grants from its record and gatekeeper, so the answer survives reloads and agrees across windows. Local provider choices cover creation before the space runs. Providers that the grant dialog cannot help with do not produce a grant refusal; login-only providers have no key option. When the composer's provider lacks access, selecting an available granted model avoids returning the first message with a refusal.

### Why registries prefill the allowlist

Setup commands commonly download dependencies, and an empty allowlist refuses those downloads. Project root files suggest registries for the Node and Python runtimes present in a space; the user can remove suggestions before creation.

### Why setup-journal matching allows clock slack

The container timestamps its journal and the host timestamps setup runs. A 2-second tolerance accounts for their clocks differing. The blocked-attempt dialog excludes allowed-but-unreachable destinations because its purpose is to offer access changes; only an allowlist refusal can be opened.

### Why lifecycle status waits for fresh lists

The busy status remains until journey and relevant session lists reflect the action, avoiding a transient stopped or unresponsive state with an inappropriate action. An already-running session read can contain restart-era marks, so it finishes before a new read begins. Deletion refreshes the journey, archives, and global session list because the latter's mark can otherwise keep a deleted sidebar group visible.

### Why cache seeding requires a known space

A deleted space's cached chats belong to its archive and their old space prefix returns 404. Space directories wait for current runtime lists before using browser cache; host directories can seed normally.

### Why the archive list drops itself on a runtime switch

The list is keyed by absolute path, and the same path can be a deleted Space's archive on one host and a live folder on the next. It used to be cleared only by the app-wide reset (`apps/runtimeEndpointReset.ts`), which the Mini Chat window does not install: after a host switch there, the old host's list still admitted that folder without a trust check, showed its chat as read-only and skipped its pending inbox. The list now clears itself on the page's runtime-switch event when the runtime key changes, so every reader of it is covered in every window. Installing the app-wide reset in Mini Chat was rejected: it resets far more than this list. A switch that keeps the runtime key (a renewed sign-in, a LAN or relay swap) reaches the same server, so the list stays and an open archived chat stays read-only; the main window's app-wide reset still clears it there, as before.

The first archive read installs one page-lifetime subscription before starting the request. Importing the module before a window exists cannot consume that subscription as a no-op. Runtime resets retire in-flight reads; their completions cannot repopulate the next runtime's list or release its pending read.

### Why closing a project preserves active spaces

Closing has no confirmation and must not interrupt an agent's turn. It stops idle running spaces to release memory while keeping their files, using the recorded project folder even if registration disappears. If the fresh list fails, it stops nothing; spaces without a registered project remain discoverable in Settings.

### Why disk labels use decimal units and shared reads

Decimal units match Docker and macOS disk tools, and a no-break space keeps the unit beside its number on narrow screens. Rows mounting together share one in-flight read per place. Sizes are a snapshot refreshed when the list opens; absent or unreadable measurements stay unknown.

### Why Settings visibility includes the feature switch before release

The feature stays hidden until the maintainer releases it. Enabling its settings key makes the places, image, and idle-stop controls accessible beforehand. Settings computes visibility when its pages open, so switching the feature off leaves the current page available until Settings opens again.

### Why root uses an origin-filtered credential list

An rpID can cover several addresses while each root approval binds an exact
origin. Filtering before WebAuthn prevents a chooser from offering a key that
the root component must reject, and avoids an empty allowCredentials list
falling through to discoverable credentials.

### Why root confirmation lives in shared orchestration

Start is reachable from row actions, repair notices and the apply/access dialogs.
The shared repair operation covers every caller, including the warning before
the native prompt. Creation retains its existing draft lifecycle after the
native ceremony succeeds.

### Why root Settings does not poll

Terminal confirmation is a separate root decision. The fingerprint remains
visible until an explicit refresh finds its fingerprint and exact origin among
approved keys. The approval action restores code entry after terminal rejection
or expiry. Older servers without a root place are not asked for the new passkey
routes. Missing root spaces remain listed for cleanup even after their project
or place disappears.

### Why MCP grants use protected status

The protected MCP client already parses the host's redacted connection list.
Space access reuses it and submits an explicit per-space grant. Global/project
selections do not authorize a grant and are not changed by this flow.

### Why passkey calls and origin reads are explicit dependencies

Root operations default to the browser's WebAuthn function and current origin.
Tests supply those dependencies directly and exercise the real HTTP boundary
without replacing an ESM module. DOM tests install and restore their own
happy-dom globals. Each test file runs in its own `bun test` process.
