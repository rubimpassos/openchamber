# Browser panel

## Ownership

This module owns the rendered browser panel, its navigation lifecycle, agent-action integration, focus protection, viewport layout, server picker and annotation-to-composer handoff. Browser policies, transport and annotation protocols belong to [the browser client library](../../lib/browser/DOCUMENTATION.md). The Electron shell owns guest sessions, proxy setup and page input.

`ServerBrowserView` pairs context-panel tabs with the selected chat's Chrome
tabs when a Server Browser provider is selected. `usePanelNavigation` delivers
requested addresses after pairing selects the corresponding Chrome tab and the
host confirms presentation of its current view identity: the
address a tab opened with, a link to an existing tab, and an address the person
enters in the address field or picks from the server list. The
service owns observed page URLs, loading and errors. The built-in provider keeps
the native webview and iframe navigation lifecycles in `BrowserPane`.

## Invariants

- `directory` identifies the panel and composer destination; `siteDirectory` identifies the browsed folder, history and servers. They can differ while a draft shows an isolated space.
- A newly requested Server Browser address survives blank service snapshots until its navigation finishes. Page-URL synchronization cannot erase pending intent, in the panel tab or in the address field.
- What the person types in the Server Browser address field stays there while the field has focus: a page address that arrives meanwhile, the blank page of a browser that just opened included, cannot replace it. The draft belongs to its panel tab (directory and tab id), so another panel tab starts from its own address even when the same field keeps focus. A field nobody is typing in follows the tab's address (`useBrowserAddress`).
- An address the person enters or picks is sent once, after the chat's browser has opened and this panel tab's Chrome tab is selected, and replaces a working page. It belongs to the chat it was asked in: a chat switch, a sign-in browser, another panel tab or hiding the view drops it.
- Queued navigation requires a confirmed presented identity equal to HTTP `state.viewId`, with the claimed tab active in the requesting session's selected scope. Canvas readiness requires a successful current-connection draw and a matching host confirmation. Failed decoding, a local ACK send, or a confirmation for another view grants no readiness. Hiding the browser zone retires its socket and pending draw; a blank discovery overlay keeps the canvas mounted.
- Chrome DevTools is drawn on the canvas of the tab it inspects, a blank tab included. While it is open the discovery list stays off the canvas, and the phone's typing field is available under the same control and connection checks as on a page. Annotation and opening in the external browser still require a page address.
- Rotating the viewport consumes a focused numeric draft before sending a viewport change, so an asynchronous parent cannot rotate stale dimensions. Focus may pass from a size field to Rotate without committing an intermediate size; leaving Rotate without activating it still commits. Escape consumes the key when cancelling a size draft so the workspace stays open.
- Existing-tab requests reach the mounted view, or the latest request is delivered when that view subscribes. Reopening a working page only focuses it.
- A sign-in browser does not receive chat-link navigation. It has no panel tab, so an address entered there is sent at once.
- A panel tab mirroring a page already opened by Chrome or the agent consumes its first-open marker without navigating that page again.
- Failed requested navigations remain associated with their scope and Chrome tab until a successful navigation, reload, history action or claim release. Selecting another tab cannot clear a failed navigation.
- A space's view attaches only after the shell configures its in-memory session proxy, including for saved public addresses. Its partition name matches the shell's contract, and external-browser opening stays unavailable because that browser lacks the space's proxy restrictions.
- Agent tabs use their own persistent profile unless the user enables shared logins. Links opened from an agent tab retain its owner, so they retain its profile and stay outside the user's tab strip.
- A webview's initial URL is captured once so prop updates cannot reset page-owned history.
- Effects that attach webview listeners depend on the mounted element in state. A stable ref alone cannot signal that the element appears after the effect first runs.
- Navigation status reflects main-frame results. A terminal failure survives a later stop-loading event, and `about:blank` cannot turn an empty or unattached view into a ready page. Crash-recovery state survives element reattachment so repeated crashes cannot reset its budget.
- Desktop history records successful loads and page titles. The display-only iframe records requested addresses because it cannot inspect the page's navigation or title.
- Agent action callbacks read current viewport state through a ref. Snapshots identify their viewport and include a bounded, per-document warning/error record so page failures and layout differences are visible to the agent.
- An action the agent was told failed does not run afterwards. The panel runs agent actions one at a time (`actionQueue.ts`) and each carries the moment the server stops waiting for it: a queued action past it is refused at its turn, so is one whose wait for the view or for the page to settle ended past it, or an upload whose files were staged past it, and input is dispatched only before it (the drawn stage's deadline is the earlier of its own and the action's, and a click, hover, drag, select, scroll or upload whose target was found after it is not sent). A request without that moment, from an older server, has no deadline. Input already dispatched and what the shell does with it are not taken back, and an agent that aborted its call is not told to the panel.
- Only the current annotation run changes panel state or attaches its result. Cancellation also reaches an overlay still starting, and leaving the tab clears overlays and live style overrides.
- Annotation dictation belongs to the field recordings (`components/dictation`). Closing the panel finishes it into the overlay, which keeps its page while hidden. A page that navigates or a closed tab finishes it too, and since its comment box is gone, the text becomes an annotation without marks in the chat the annotation was for; with no chat it stays in a notice with Copy. Only the user's own Escape or Annotate toggle discards it. Delivery is confirmed by the overlay, so text sent to a settled one is kept as well. The text has one owner: the overlay takes it and ends the recording in one step, and its reply says whether an Attach was queued. A queued Attach owns the text, and a closing window waits for it, because it carries the marks; only when it did not happen, or when a window closes with no Attach queued, does the text go to the chat by itself. Transcript delivery precedes the idle-state message; a failed recording leaves a waiting submit unsent for review. Model-download status appears in the overlay while recording continues.
- A frame annotation captures only the visible area clipped by the window and scrolling ancestors, after overlay teardown and repaint. Hosts without desktop capture attach the annotation without an image.
- A rendered page in a pinned chat attaches its comment and screenshot to that column's composer and returns focus there. The main chat and standalone panels use the published main composer address, including its expanded `/btw` fork.
- A sign-in request the shell forwards for a tab's page shows as a form over that tab's page, one at a time, and the page waits for its answer. A navigation the page commits cancels the requests still open, because the page went on without them; closing the tab cancels them too.
- A Server Browser view that is not on screen holds no picture socket, no state polling and no typing field: its host passes no tab (`tabID` null), as the desktop zone does for a tab of another kind and the phone's workspace drawer does for a hidden Browser tab.
- A certificate warning belongs to the webview with the pending load. It takes focus on Cancel when shown in the active tab. Trust requires 500 ms of tab visibility and window focus. Stopping the load or starting a new cross-document main-frame navigation dismisses the warning. Electron main owns certificate decisions; display-only iframe runtimes have no prompt.
- While the desktop pane shows a failed tunnel, the view behind it still holds the previous page. Back and Forward are disabled and Reload retries the failed address, so no toolbar control acts on a page the user cannot see.
- `useLatestBrowsableUrl` gives the desktop webview the same guarantee: opening a tunnel can take longer than a later address, so only the latest request moves the page. The device bar keeps a typed width or height as a draft until blur or Enter, because a size clamped on every digit could not be typed.
- Iframe tunnel resolutions are generation-scoped. A later navigation, return to discovery or teardown invalidates an older resolution so it cannot replace the selected page.

## Decisions

### Why a pinned chat's annotation reads the column's comment-composer scope

A pinned column never publishes its composer address (`useComposerInlineContext` skips it), so the published address always belongs to the main chat or its `/btw` fork. A rendered page in a pinned chat therefore reads the scope its column's comment composer registers, at attach time, and builds the screenshot's draft identity from the same runtime, directory and session the pinned composer uses. A read-only pinned chat has no composer, so it has no scope and the annotation is refused before the overlay starts.

### Why the sign-in form covers the tab and not the window

A page in a background tab or an agent's tab can ask for a password while the user works elsewhere. A window-wide dialog would block the app for a page the user is not looking at, so the form sits over its own tab's page, as a browser's prompt sits over its tab, and waits there until the user opens the tab.

### Why panel URLs are not navigation commands

The service also writes page URLs into panel tabs after navigation and redirects.
Replaying every target-path update would navigate on service synchronization.
Explicit first-open markers and existing-tab load requests distinguish user
intent from observed page state.

### Why an entered address waits for host-confirmed presentation

A dock command carries the generation of the view it was built from, and the
service refuses it once the view has moved on. A panel that just opened has no
generation, then no browser of its own, then a Chrome tab that is not selected
yet, and each of those steps moves the view. HTTP can report that selection
before the host has processed the picture's ACK, so selecting the tab alone
still sends a command stamped with the previous picture. `usePanelNavigation`
holds the address until Canvas has drawn that view and the host confirms its
retained identity after advancing the shown service sequence. Retrying the
refused command can instead land after another chat is selected.

### Why a typed address is a draft kept apart from the page address

The view used to copy every new page address into the field. A browser that
opens while the person types reports `about:blank` between the last key and
Enter, so the typed address was replaced and Enter loaded nothing.
`useBrowserAddress` keeps the typed text as a draft owned by its panel tab and
shows the tab's address only when there is no draft. A new address drops the
draft unless the field has focus, which the toolbar reports from the field's
own focus and blur events before it does anything else with them. Focus sits in
a ref: as state, a blur would run the synchronization again and wipe a draft
the person only stepped away from. Holding back every address while the field
has focus was rejected too, since a field that was focused and left unedited
would keep an address the page has moved on from. A draft left behind without
focus stays until the tab's next address, as it did before.

An unedited focused address stays fully selected when its live value changes,
so the next keystroke replaces the new value. A panel owner change resets that
editing state even if the same input keeps focus.

### Why the iframe exposes fewer controls than the webview

Cross-origin iframe pages are opaque to the app. Inspection, console and page annotation controls require the Chromium host and stay absent on the display-only fallback.

### Why the iframe's loading strip ends at the frame's `load`

`load` is the only loading signal a cross-origin frame gives the app. The strip blinks from a frame's mount to that event, the browser's signal that the page has loaded; it does not promise that every resource is done, since lazy-loaded images and similar requests do not hold it back. Navigation inside the frame never starts the strip, and a page that keeps working after `load` (dynamic imports, top-level await) shows none, because no event reports either. WebKit fires no `load` for a frame whose load fails (a refused or reset connection), so the blink is bounded: after `FRAME_WAIT_MS` on the shared clock the strip turns static and dim, which says neither loaded nor failed, and the frame keeps loading. The quiet strip stops listening to the clock, so a page that never loads costs no ticks. A late `load` still clears it. The loading state lives in `BrowserFrame`, keyed like the frame, so Reload or a phone tunnel reload mounts a new frame with a fresh wait, and Home unmounts the frame so the next page opened starts one too; comparing the key with the last loaded one would call a frame that remounts at the same address loaded. Reload never turns into Stop here, because a cross-origin frame's window refuses `stop()` from the app. The mobile drawer pauses the shared clock while Preview is hidden, so a waiting strip does not tick in the background; the frame stays mounted and shows its current state when Preview returns. The Chromium webview keeps its own static strip and Stop, driven by the webview's loading events.

### Why the webview mounts with its resolved source

A background view can lose an imperative initial navigation or ignore a later source mutation. Tunnel resolution completes before the element mounts; a failed resolution supplies a blank source with an explicit error so the panel can finish mounting without loading the wrong machine's page. A tab opened from a page's link is the one exception: `src` cannot carry a referrer policy, so it mounts at `about:blank` and loads its address with the page's referrer once the guest is ready ([why](../../lib/browser/DOCUMENTATION.md#why-a-tab-opened-from-a-link-loads-after-dom-ready)).

### Why opening waits for both loading and rendering

Lazy chunks can replace a splash after loading completes, so agent answers wait for page quiet as well as document readiness. The waits are bounded inside the server action budget, with an app-side timer for pages whose own timers stop; a continuously loading stream can return `settled: false` without making the open fail.

### Why hidden actions reveal the stage through styles

Hidden, clipped and off-window webviews can lack a composited surface and fail capture with `UnknownVizError`. A fixed, transparent stage inside the window provides a drawable surface without moving the node, which would reload its webview; input additionally enables pointer events underneath app content so cross-origin presses reach the page without exposing it to the user's pointer.

### Why macOS fixed viewport screenshots hold the last preview frame

A fitted preset can shrink the guest raster before capture on macOS. There, a visible fixed viewport holds a decoded frame at the live fitted scale while Chromium draws the guest at native scale and captures the full viewport. The capture override and the preview scale are separate properties, so a resize updates the visible frame without changing capture scale. The frame stays until the guest redraws at the current fit. Windows uses the regular fitted capture: unscaling can clip or repeat viewport edges even when the JPEG dimensions are correct. Other platforms retain the regular path as well. Switching viewport or closing the guest aborts the capture; fixed viewport captures also abort when their tab is shown or hidden, since the original stage setup no longer applies. An aborted capture cannot return a late JPEG.

### Why frame waits distinguish a stopped compositor from a busy thread

Capture and real input require 2 drawn frames. A timely interval with no frames reports that drawing is unavailable; partial frame progress or a late timer restarts the wait because either can occur while the app is still drawing.

### Why agent input preserves user focus

Focus emulation keeps page pickers and clipboard operations working while the user types in the app. If emulation is unavailable, real focus is held only during input and released before navigation waits; focus the user already placed in the page, or deliberately moves during the action, remains theirs.

`browser.type` and `browser.press` are the exception: they always hold real focus on the page, in a hidden tab too, because Chromium sends keyboard input to the focused widget even under emulation, so emulated focus let typed text land in the chat composer. The hold starts once the input stage is drawn and ends when the action finishes or its deadline passes, then focus returns to where the user had it when the hold started; keys the user types meanwhile go to the page. The shell sends each key only while the page still holds the window's focus, whether or not the app window is the active one, so typing works while the user is in another app and stops once focus moves to the composer. A window has one keyboard focus, so keyboard actions in different tabs of one window take turns: the next one takes focus only after the previous one released it, and an action whose deadline passed while it waited never takes it. The rejected alternative is keeping emulation for keyboard actions, which reports success while the text goes elsewhere. This stays until the browser moves to its own `WebContentsView`.

### Why keyboard input carries one deadline

The keyboard action's drawn stage owns the deadline (`usePageDrawn`) and passes it explicitly to the page driver, so the driver's own dialog check cannot open a fresh one; the driver refuses to focus a target once it passed, and every step of a keyboard action (the `Delete`, the inserted text, the optional `Enter`) carries that same time, and the shell refuses any key event past it, a key release included. A timed-out action keeps running in the background, and a later action may have focused the page again, so a per-step deadline or a focus check alone would let its late input type into the next action or the user's draft.

### Why an action the agent stopped waiting for is refused before it starts, and not cancelled

A step that is already running cannot be taken back: a click the shell is dispatching, a page load, a wait for the page to settle. Racing the whole action against its deadline would answer sooner and leave the action running, which is the same bug one level up. The checks sit where nothing has happened yet: when the action leaves the queue, after the long waits that come before input, and after the target is found, right before the pointer, the option, the scroll or the files are sent. The wait for the page to settle after the dispatch is not checked, because refusing there would report that an action did not run when its input did. The shell's pointer operations take no deadline of their own (its keyboard operations do), and the guard lives in the renderer, so a shell older than the UI the server serves keeps working: no field crosses the IPC.

### Why the focus guard extends beyond the action

A navigation started by an action can autofocus after the action returns. The guard remembers the initial deep active element, checks window blur on the next task because guest focus can skip app `focusin`, and protects app focus through the settling interval.

### Why agent dialogs are enabled before document readiness

A dialog opened during loading blocks `dom-ready`, so waiting for readiness before answering it deadlocks. Dialog handling begins with an attached view, runs actions serially because answers belong to the whole tab, and rejects blocked non-snapshot actions before focus emulation; default rejection avoids holding the user's window open as a sheet.

### Why viewport changes wait before answering

The device bar opens when the agent changes layout so the new size is visible to the user. Resizes and input-triggered navigations get time to land before the response, keeping the next snapshot tied to the resulting page.

### Why fill-mode page width is pinned during layout motion

Every webview resize waits for the guest process to paint and can stall the app's animation. Width is pinned before the first animation frame, takes the known final size when growing, and grows in spare-width steps only when necessary; the observer rechecks a target published a render late, while the bottom zone's height never becomes a width target.

### Why dragging catches up at short rests

A drag has no known final width, but holding an old width until release looks broken and resizing on every pointer frame stalls movement. The page catches up after a short rest and publishes stage size when layout settles; explicit device viewports keep their chosen layout size and only change visual scale.

### Why gateway waiting has a separate short budget

A listening gateway can return a 5xx while its app starts. Waiting applies only before the first good load and stays short so genuine build failures become visible; the probe uses HTTP status rather than site-specific error-page text.

### Why error pages wait only while a project action runs

A local proxy such as portless listens before the app behind it and answers 404 until the app registers, so the page loads and never fails. The webview's own document status, from `did-navigate`, covers `*.localhost` names the host probe refuses. A 404 is also a real app's answer, so it is retried only while the action that opened the page runs and for at most 2 minutes; without the cap, an app whose start page is a 404 would reload for as long as its action lives.

### Why gateway probes use the original host address

Probing runs on the server, where a client's ephemeral tunnel port has no meaning. Isolated-space addresses are also outside the host's probe boundary, so their loaded pages count as served without a host probe.

### Why retry visibility preserves the waiting state

Agent-owned or agent-driven tabs count as watched even in the background, and a running project action can still be bringing its server up. A paused retry and a navigation in progress keep the waiting screen to prevent flashes of the error page; restored-load classification persists across visibility changes until its actual settled load is accounted for.

### Why redirect recovery has a per-address budget

Links can be retunnelled before navigating, but redirects are already loading when reported and recover through their failure. Each address recovers once so a genuinely missing port fails; an explicit user request resets that budget while an automatic retry preserves it.

### Why the server picker polls only while shown

Servers start seconds apart, so one discovery snapshot is insufficient. Each poll inspects listening ports, making hidden-panel polling wasteful; a stopped space yields an empty list without requesting it and resumes discovery when the space runs again. Discovery failure remains distinct from an authoritative empty list.

### Why announced servers bypass hidden-port filtering

An announcement represents a server the user just started and makes that port relevant. Servers outside known projects remain behind the hidden-list affordance, and opening a candidate clears its announcements so old offers do not remain behind the loaded page.

### Why only the server list scrolls

A centered column that overflows can clip its own top beyond scroll reach. Keeping the surrounding panel fixed and letting only the shrinking server list scroll preserves access to every row; unavailable rows use `aria-disabled` so their explanatory marks retain pointer tooltips.

### Why address suggestions select on click with mouse-down cancelled

Address-field blur closes the list before a click can select a row, so a suggestion cancels mouse-down and the field keeps its focus. Selecting on pointer-down, the earlier approach, opened a row the moment a finger landed on it, which made the list impossible to scroll on a phone. The toolbar owns keyboard selection, resets it when the address or focus changes, and cycles through an unselected state so the typed address stays reachable.

Arrow keys and Ctrl+N/P share that selection. Composition events belong to the
input method; accepting an IME candidate cannot navigate a history suggestion.

### Why the toolbar counts the actions that fit and not `ActionToolbar`'s fold

The address is the only part of the row that can shrink, so the action group never overflows its own box and its fold never ran: on a phone the address collapsed to 28 px under the buttons. The toolbar measures its row and its navigation buttons, keeps 144 px for the address, and moves the actions that do not fit into More (`browserToolbarRoom.ts`). The count changes state only when it changes, so a panel resize does not re-render the row per frame.

### Why a phone types through a hidden field and not the picture

A canvas cannot open a touch keyboard. A field inside the picture's container takes the keyboard and its changes go out through the picture's own input queue, in order with taps, under the same control and frame checks. It mounts only while this viewer holds control, so handing control back closes the keyboard, and a key pressed in it never also reaches the container's key handler.

### Why typed changes are compared by grapheme

Autocorrect and input methods replace text the page already has. The field's previous value is compared with the new one by grapheme (`remoteTyping.ts`). Removed graphemes become Backspace presses where Chrome's Backspace removes exactly one of them (single code points, emoji sequences); a letter with combining marks would lose only its last mark, so those are selected with Shift+ArrowLeft and replaced. The remembered text starts over on a tap in the page, Enter, a paste, an editing key, a refused input, another tab or chat, and a page load, so a correction cannot delete in a field it was not typed into.

### Why a finger drag scrolls and does not drag the mouse

Sent as mouse events, a finger drag selects text in desktop Chrome. A touch that moves past 8 px sends wheel deltas anchored where it began; one that stays put is a click on release (`touchGesture.ts`). A fast release adds one more wheel step in the same direction, capped at the page height: a frame loop for momentum would be a timer in UI code, and Chrome animates a wheel step itself.

### Why a custom viewport size commits on blur and not per digit

Each digit used to be applied at once and clamped to the minimum, so typing "1" became 240 before the second digit. The boxes hold a draft; Enter in the width moves to the height, Enter in the height leaves the field, and leaving a field applies it.

### Why a phone picks the device preset from a sheet and not the dropdown

The preset list has 9 values, and on a phone the app picks a value from a sheet; an anchored dropdown there is kept for 2 to 5 actions. `BrowserDeviceBar` shows `MobileOverlayPanel` with one `MobileSheetRow` per preset when `useDeviceInfo().isMobile` is true, and the shared `Select` otherwise. That flag describes the device the app runs on. The viewport of the page in the panel is a different thing: a desktop window that emulates an iPhone keeps the `Select`. Both pickers apply a choice through the same `onViewportChange` transition, and the phone trigger keeps the `Select` trigger's chrome and 12rem cap, so the bar's row has the same width in both.

### Why annotation images attach before prompt text

An upload can fail, so the prompt describes only an image that actually landed. The screenshot belongs to the annotation row, and the user's comment stays in the draft's editable text; the completed draft is accepted as written because the overlay is already gone and refusal would lose the marks and comment.

### Why frame annotations probe and tear down without waiting for a reply

A navigated frame or a page whose CSP blocks the bridge can never answer, so startup has a bounded probe. Cancellation posts teardown before disposing the listener because a departed page cannot acknowledge it; Escape also works from the app because focus can leave the page.

### Why microphone levels bypass the transcript queue

Transcript and state messages require ordering, but microphone levels become stale while queued. A level send already in flight is allowed to finish while new samples accumulate into the next peak, bounding traffic without delaying the transcript.

### Why overlay dictation has a narrower shortcut contract

The overlay matches physical letter and digit keys in a single chord, so other shortcuts remain unavailable there. VS Code has no OpenChamber dictation server behind its bridge and exposes no annotation microphone.

### Why mobile Back uses a frame-history guard

The opaque iframe's internal history belongs to the WebView and takes priority over leaving the preview. Walking off the guard triggers the preview's own history step; the handler avoids reading the reported state because WebKit can report the departed guard's state after crossing a full load. Reload resolves a phone-local tunnel listener again because background suspension can reclaim the previous listener.

Server Browser has authoritative history on the server. Its registered Back
handler closes DevTools, then navigates that history, and yields to the shell
only when the page has none. Hiding the view releases the handler.
