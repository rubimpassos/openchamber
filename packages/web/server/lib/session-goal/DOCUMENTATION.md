# Session Goal

Server-side control loop that keeps a session working toward a user-defined
objective stored under `metadata.openchamber.goal`, with Jev (the
classification model) or the small model as an independent progress check. Built on OpenChamber's backend-driven
architecture (session-assist is the structural template): the loop lives in
the web server and survives UI disconnects.

## Ownership

This module owns objective storage, goal creation, objective routes and the
server-side progress loop. OpenChamber's session metadata store owns persistence
and calls `notifyGoalChanged` after saving a goal. OpenCode owns session execution;
the UI owns arming goals and presenting their state.

## Invariants

- Goal writes re-read OpenChamber's metadata and check the logical goal id so a
  replacement or clear during a tick drops the stale write. Metadata updates
  preserve neighbouring feature payloads.
- Objective storage validates session ids before filesystem access. Metadata
  contains a flag, never a caller-supplied path, so it cannot select arbitrary files.
- A file-backed objective is read on every tick to support live edits. An
  unreadable file uses inline text when available; without either, the tick
  sends no continuation with an empty objective.
- Synthetic messages count as user-shaped pending work for quiescence, but
  completion notices do not start a new round for background-command waiting.
- Audits select the newest non-summary assistant's execution information.
  A compaction's summarization model and agent must not become the checker input.
- Consecutive truncation checks use completed, non-summary assistant turns and
  creation timestamps, with array position breaking ties. Unknown timestamps
  are excluded so unrelated messages cannot hide known chronology.
- Checker provider and model are written together. Jev clears the provider so
  the UI cannot pair its model with a previous small-model provider.
- Background audit content stays on the session's provider unless the user
  explicitly selects a small model. Passing the preferred provider preserves
  that boundary; configuring a classifier for another feature is not goal consent.
- The job list is read again after the message tail so work started by that
  turn, including subagent shells and images, holds the audit before it nudges
  the agent over running work.
- A wakeup received during an in-flight tick remains pending until that tick
  ends. Mid-goal edits leave its pending read intact. An abort invalidates the
  tick and pauses the goal even when a resumed tick is in flight, unless it is
  the late interruption of an execution paused before Resume with no execution
  started since.

## Goal payload (`metadata.openchamber.goal`)

```
{
  id,                      // opaque per-logical-goal id; stale-write guard
  objective,               // inline user text (fallback), <= 5000 chars
  objectiveFile,           // true: objective text lives in a server-side file
  status,                  // active | paused | blocked | budgetLimited | complete
  tokenBudget,             // optional positive int
  tokensUsed,              // tokensCommitted + current segment (snapshot - baseline)
  tokensBaseline,          // segment start snapshot (pre-goal turn; 0 after compaction)
  tokensCommitted,         // closed segments' total (one segment per compaction)
  turnsUsed,               // auto-continuations sent (capped at the Settings turn limit)
  auditFailStreak,         // consecutive progress checks that could not run
  statusReason,            // why settled; 'resumed' is a kickoff signal from UI
  evaluationProviderID,    // provider of the latest check; '' when Jev answered
  evaluationModelID,       // model of the latest check (Jev's model id for Jev)
  lastAccountedMessageID,  // incremental accounting cursor
  driver,                  // optional: extension plugin that runs this goal (contributes.goal.driver)
  createdAt, updatedAt
}
```

The UI writes goals (create/edit/pause/resume/clear) by patching this
metadata; the runtime never creates a goal on its own. Goal creation happens
at send time via the arm store (`useSessionGoalArmStore`): the composer
target button arms "the next prompt is the objective", and the run-as-goal
flows (fork-from-answer dialog, plan implement dialog) arm the same way —
the plan flow additionally supplies an objective OVERRIDE carrying the plan
content, since "Implement this plan: X" alone gives the audit nothing to
judge against. Queueing a message consumes the arm too: the goal travels on
that queued item (`goal` in `../message-queue`) and starts when that item is
delivered, by the server queue or by a send from the queue row, and a queued
item without a goal never consumes the composer's arm. The armed send also attaches a synthetic system-reminder
part telling the agent goal mode is active and that each turn should end
with a factual done/verified/remaining statement for the independent audit.
Freshness/stale-write protection is by `id`: every runtime write re-reads the
session and drops the write when the stored goal id no longer matches.

## Driven goals (`driver`)

An extension may declare `contributes.goal: { driver: "<id>" }`: its plugin
runs goals itself (oh-my-openagent's `/goal`) and mirrors each one into this
same metadata with `driver: "<id>"`. While an enabled installed extension
declares that driver (`isGoalDriverActive`, read from the guest catalog), the
tick returns right after reading the goal: no audit, no accounting, no
continuation. The plugin owns all of that and writes status, tokens and turns
back. Everything the UI does still goes through the metadata (strip, Work
Status row, sidebar icon, pause/resume/edit/clear), and the plugin applies
those writes to its own goal. A driven goal keeps its objective inline,
because the plugin cannot read OpenChamber's objective files. When the
extension is paused or removed the goal is an ordinary goal again and this
loop picks it up on the next idle.

Pausing persists `status: paused` before aborting the current turn. The abort
can emit idle immediately, so the driver must already be able to read the
pause when it decides whether to continue. A failed metadata write does not
abort the still-active goal.

## File-backed objectives

The objective TEXT lives in `<data-dir>/goals/<sessionId>.md` (data dir =
`OPENCHAMBER_DATA_DIR` or `~/.config/openchamber`), keyed by the SESSION ID:
sessions are globally unique and carry one goal at a time, so the mapping is
deterministic and a new goal simply overwrites the file. Metadata carries
only `objectiveFile: true` — never a path — so user-writable metadata cannot
become a file-read vector (`objectives.js` also validates the id shape
before touching the filesystem). Rationale: metadata rides every
`session.updated`, so multi-KB objectives must not live there.

- `objectives.js` — write/read/delete, 5000-char clamp.
- `routes.js` — `PUT/GET/DELETE /api/goals/objective/:sessionId`
  (OpenChamber-owned, registered before the generic proxy; JSON parsing via
  the `/api/goals` family in core-routes). The UI writes the file BEFORE
  patching the goal metadata and falls back to an inline objective when the
  write fails; `clearSessionGoal` deletes the file best-effort.
- The tick resolves the effective objective fresh on every cycle (the file
  is live-editable mid-goal) and falls back to the inline `objective` when
  the file is unreadable — a goal never dies because a file went away.
- UI display fetches content via the GET route
  (`useGoalObjectiveContent`); in VS Code the route is unavailable, so the
  strip shows a generic goal title (display-only fallback by design).
- Server-created goals write the file through `create.js`, which also owns
  objective fitting, inline fallback, metadata creation, and the synthetic
  first-turn reminder shared by scheduled tasks and CLI-created sessions.

- Forks: OpenCode copies the source metadata into a fork, goal included.
  The UI fork paths (`forkAfterMessage`, `forkFromMessage`, `/fork`) then copy
  the objective file to the fork's id, or inline the text when that write
  fails (`packages/ui/src/lib/sessionForkInheritance.ts`). The copy re-reads
  the fork's goal id first and is skipped when the user armed a new goal on
  the fork meanwhile. Forks made through `POST /api/openchamber/sessions/:id/fork`
  (CLI, scheduled tasks) get the same repair server-side before the prompt is
  dispatched (`openchamber-sessions/fork-inheritance.js`); UI forks call
  OpenCode directly, so both implementations exist. `/btw` forks drop the goal
  with the rest of the inherited namespace.

### Captured goal preparation

`createSessionGoal(input, preparation?)` accepts a private second argument from
trusted server composition. All three dependencies are mandatory together:
`generateSmallModelText`, with the existing shared small-model generation
contract, `writeObjective`, with the existing objective-storage contract, and
`persistSessionGoal`, bound to the captured metadata owner. They are separate
from the normal goal options and cannot be selected by model or HTTP input.
Incomplete preparation dependencies fail before fitting or storage. Supplying
them never selects the default generator, host objective directory or the
ordinary input's persistence callback.

The private preparation dependencies may also supply `identity: { id,
createdAt }` from a durable owner. It fixes the returned goal ID and timestamps
before its metadata commit; ordinary callers retain generated IDs and timestamps.

Fitting, the 5000-character limit, goal options and file-before-metadata ordering
remain shared. Ordinary generation failures still trim the objective; ordinary
storage failures still save it inline. A local `SmallModelAdmissionRefusedError`
or `GoalPreparationRefusedError` is rethrown from either boundary before fallback
or goal activation. The latter carries captured preparation persistence or owner
refusal without inventing a model request context. A fitting
refusal precedes all objective and metadata writes. The storage owner must
refuse before writing when it uses this authority error. Metadata persistence
rejections propagate as before; a file already written before a failed metadata
commit remains, matching ordinary creation.

This port installs no Bot owner or running instance. Composition must supply an
admitted captured small-model backend and storage/metadata callbacks for the same
owner. Short objectives need no inference; captured owner authorization and
durability remain that composition's responsibility.

The unmounted `bots/work-goal-lifecycle.ts` now supplies this composition for
eligible local native Bot sessions. Its host record owns the goal payload and
pending transition atomically. It uses the existing work owner lock, admitted
captured fitting, stable preparation identity and Space objective route.
Preparation-specific objective keys prevent a delayed old write replacing a new
objective. The scoped owner resolves that key; child metadata and UI projection,
runtime startup, tick and continuation remain separate.

### Why captured preparation requires a complete dependency set

Generation alone would still write host objective files, and objective storage
alone would still infer through the global client. Requiring the metadata owner
with both ports keeps preparation within one explicit instance without changing
ordinary callers.

## Flow

1. `createSessionGoalRuntime` subscribes to the global SSE hub (same pattern
   as session-assist — it needs the envelope's `directory`).
2. `session.status: idle` arms a 3s per-session timer; `busy`/`retry` clears
   it. The window only lets a burst of status events settle: every check
   after it reads live state. Rechecks while work goes on without the parent,
   and retries after a failed read, wait 15s instead. A `session.updated` carrying a fresh active goal (`turnsUsed === 0` or
   `statusReason === 'resumed'`) arms a kickoff timer — 3s for fresh goals,
   ~250ms for an explicit Resume so the nudge feels immediate — since setting
   a goal on an idle session emits no status transition.
3. On fire (`tick`), gated by the `sessionGoalEnabled` setting:
   - fetch session (skip sub-agent sessions and workflow agents; a session an
     agent runs for its own work, `ownWork`, keeps its goal), require an
     `active` goal.
     A failed session read skips the audit and continuation. It retries after
     15, 30, then 60 seconds. After another failure, it re-reads goal metadata
     and settles a still-active goal as `blocked` with a reason and the usual
     settlement notification. A successful session read resets the counter.
     Updates for paused, cleared or settled goals and fresh or resumed active
     goals cancel the old retry window, as do session status events and a user
     abort. A mid-goal edit leaves the counter, the armed retry timer and an
     in-flight read alone, since that tick is the goal's only pending work.
     An abort invalidates the in-flight tick and separately pauses the goal.
     A failed pause retries while later ticks wait; a new goal or Resume
     cancels the pending pause, and a session OpenCode reports as gone ends
     the retries;
   - authoritative live-activity check after the quiet window: re-read
     `/api/session/active`, bail if the parent resumed; then read OpenCode's
      job list (2.2.6+) for the whole subagent tree and bail while a
       background subagent or image runs; then read active sessions' parent
       links and bail while a direct child is active, since child sessions OpenChamber starts
      itself (workflow agents) are no OpenCode jobs and an older OpenCode has
      no job list. The loop rechecks after
      another quiet window so a missed parent idle event cannot strand the
       goal when the child finishes. Historical children are never paged.
       Unknown status, child, job or shell activity skips the audit and
       continuation and retries after 15, 30, then 60 seconds. A fourth failure
       blocks the goal with a resumable reason. Confirmed running work or a
       complete activity check resets this separate activity-failure counter;
      these reads live in `../opencode/session-activity.js`, shared with the
     notification runtime;
   - messages come from `/api/session/:id/message` as v2's flat records
     (`type`, `content[]`, `model`, `finish`, `tokens`); `toLoopMessage`
     projects them into the `{ info, parts }` view the rest of the tick reads,
     and a completed `compaction` record plays v1's `summary: true` assistant
     turn. v2 gives a compaction only `time.created`, so the projection
     stamps `time.completed` from it: every "finished" check in the tick reads
     `time.completed`, and without it a compaction looks still running. Other
     plumbing roles are dropped from the view;
   - quiescence check via the message tail (trailing user message or
     unfinished assistant reply → bail; the next idle transition re-arms,
     except after an unchecked continuation, below);
   - background commands: the shells in the job list, read again after the
     messages so a command of the turn just read is listed; it includes the
     commands the session's subagents started. An OpenCode without the job
     list is asked `shell.list` for the session's directory (the header-scoped
     read in `../opencode/session-activity.js`; that location is already
     running), which sees only the session's own commands. A command started
     in this round, at or
     after its newest non-synthetic user message (the goal's start when none
     is in the window), holds the audit: OpenCode wakes the session with the
     result, and auditing earlier reads "waiting for the tests" as unfinished
     and nudges the agent over a running command. Commands from earlier rounds,
     such as a dev server, are not waited for. The goal instructions tell the
     agent to stop every command that does not finish on its own before ending
     a turn, since the wait cannot tell a server from tests. After 30 minutes
     the turn is audited as it stands: a command running that long is most
     likely a server left running. Resume, and a turn that ended in an error or
     abort, do not wait. An unreadable list is unknown and rechecks;
   - token accounting as a SNAPSHOT of the latest completed assistant turn:
     `input + cache.read + output`. Earlier turns' inputs and outputs fold
     into the next turn's cache, so the latest snapshot already carries the
     whole run's paid tokens — no summing across messages. Goal-relative via
     `tokensBaseline` (the same snapshot of the newest pre-goal turn,
     captured on the first tick). Compaction (an assistant message with
     `summary: true`) breaks the snapshot chain, so accounting is segmented:
     the summary message closes the segment into `tokensCommitted` from the
     latest known pre-summary snapshot, with previously displayed usage as a
     continuity floor. OpenCode reports the summary's own tokens as zero, so
     the summarization call is uncounted. The next segment starts with a zero
     baseline.
     `tokensUsed = tokensCommitted + current segment`, kept monotonic so
     unflagged context shrinks never move the budget backwards;
   - a user abort pauses the goal instead of blocking it: the event path in
     `processPayload` pauses on an interrupted execution event
     (before any tick could send a continuation over the user's explicit
     stop), with a tick-side safety net. Messages sent while paused leave
     the goal alone; Resume re-arms the loop, and resuming over an aborted
     tail skips the audit and goes straight to a continuation nudge;
    - terminal checks, cheapest first: assistant turn error → `blocked`;
      `tokensUsed >= tokenBudget` → `budgetLimited`;
      `turnsUsed >= ` the turn limit (Settings → Goal, `sessionGoalMaxAutoTurns`, 1–200, default 20; read on every tick) → `blocked`;
    - error classification is independent of `finish`: `aborted` and `MessageAbortedError`
      keeps the pause/resume behavior; only a `finish: "length"` with no
      error, or `MessageOutputLengthError`, is an in-progress truncation that
      skips the audit and continues. Any other non-null error wins over a
      length finish and blocks with its non-empty `error.name`, or
      `assistant turn failed` when unnamed;
    - length recovery is bounded separately from the token budget and
      auto-continuation cap: the first truncation permits one continuation, but
      a second consecutive completed, non-summary assistant turn that is also
      truncated settles the goal as `blocked` (`repeated output truncation`).
      The consecutive state is derived from the loaded message history, not
      persisted, using `info.time.created` chronology rather than message IDs.
      Summary messages are not agent turns; an ordinary completed assistant
      turn naturally breaks the consecutive condition. Explicit Resume grants
      one new recovery attempt over the same transcript; the continuation
      consumes that permission, so another truncation blocks again. Resume
      does not bypass assistant errors or the token budget;
   - otherwise, a progress check of the objective + the last assistant turn
     only — no conversation history and no continuation prompts (`audit.js`).
     Three yes/no questions: does the report say all requested work is done
     (`all_done`), does it name requested work the agent still has to do
     (`remaining`), and is the agent stopped by something only the user can
     provide (`needs_user`). `decideProgress` combines them in code:
     `needs_user >= 0.5` → blocked, `all_done >= 0.5 && remaining < 0.5` →
     complete, anything else → continue. Jev answers with probabilities; the
     small model answers the same questions as JSON booleans read as 1/0, so
     there is one format and one decision. The long turn is cut to its head
     and, mostly, its tail, where the report sits.
     Who answers: Jev when `sessionGoalChecker` is `classifier` (an explicit
     pick; the default is `small-model`, since a classification provider set
     up for another feature is not consent to audit goals with Jev) and a
     classification provider can run it (`classifierEndpoint`, owned by
     `../routing`); the small model otherwise, and also when Jev fails this
     time (the session's own provider/model
     preferred). The check is the SOLE termination authority besides the hard
     stops above — the working agent has no channel to settle its own goal.
     `complete` and `blocked` settle on the first such answer: a blocked turn
     waits on the user, and another nudge would only spend a turn repeating the
     question (`statusReason: 'waiting for user input'`). There is no note: the
     strip shows the objective. A check that cannot run tolerates ONE
     consecutive unchecked continuation (`auditFailStreak`); a second
     consecutive failure settles the goal as `blocked` ("progress audit
     unavailable") — resumable, and settling resets the streak so Resume gets
     fresh tolerance. A dead checker can never drive the loop blind to the turn
     cap. While the persisted streak is above zero, the loop does not rely on
     a later `session.status: idle` event to make the second attempt, because
     that event can be lost and the goal would sit active on Evaluating
     forever. It rechecks at the activity interval instead: after the
     continuation, also when the POST was rejected (the recheck finds the same
     reply at the tail and audits it again); through a busy or retry status
     event and a tick that finds the session working, until the turn ends (a
     status event that lands while a tick is in flight makes that tick stale,
     so the event arms the recheck itself and it waits for the tick to end);
     after a restart, from the persisted streak alone. An idle session whose
     tail is the continuation itself, or an unfinished reply, is waited on
     after 15, 30 and 60 seconds, then the goal is `blocked` with a resumable
     reason ("The continuation produced no reply to check"); Resume on the
     same stuck tail waits and blocks again the same way. Recovery never
     sends a second continuation, and an unreadable message list during it
     follows the activity-failure backoff. A healthy checker arms none of
     this. Measured on 144 hand-written goal-report turns plus 8 real ones (a
     private lab outside this repository): Jev 142/144 with both
     misses on the safe side, gpt-6-luna 141/144. Change the questions or the
     threshold only with a new run of that lab. A small, narrow wording change
     to a criterion in `audit.js` needs only a few targeted cases on Jev and
     the small model;
   - continue: persist accounting + `turnsUsed` first (a crash after the
     write just waits for the next idle tick; the reverse could double-send),
     re-check the tail, then `POST /api/session/:id/prompt` with the
     continuation prompt. v2 keeps the model and agent on the session, so the
     prompt runs on what the session already uses; nothing is re-selected —
      the goal spends the session's own subscription. A user Stop or goal
      Pause before the prompt is sent, or an application-owned known-unsent
      refusal after the final tail check, returns the reserved turn through a store transaction
     on the same goal that preserves later goal changes; a moved tail or a
     failed final read keeps the turn charged. A failed return retries until
     it lands, the goal is replaced, or Resume resets the turn count.
4. Settling (`complete`/`blocked`/`budgetLimited`) fires the injected
   `emitGoalNotification` so the user hears about it even with the UI closed:
   desktop + UI broadcast + the standard push fanout (web-push with full
   text; APNs with a generic per-type title and the session name as body).
   It obeys the notify-on-completion setting. Conversely, while a goal is
   ACTIVE the notifications runtime suppresses per-turn "ready"
   notifications on every channel — they would only echo the loop's own
   continuations; error/question/permission notifications are untouched.
   Pausing a goal from the UI also aborts the running turn (and vice versa —
   an abort pauses the goal), so "stop" means stop on both axes.

## Continuation prompt

Built in `continuation.js`: the objective as untrusted user data in an
XML-escaped `<objective>` block, budget numbers,
`GOAL_MISSION_INSTRUCTIONS` (`audit.js`), keep-the-full-objective and
work-from-evidence rules, a completion-audit instruction, and
`GOAL_REPORT_INSTRUCTIONS` (`audit.js`): the final message ends the run, stop
background commands that never finish before it, and close it with four
lines, Done, Verified, Remaining and Needs from the user, each with "nothing"
said out loud. The audit sees only that final turn, so the report is its
evidence; Remaining and Needs from the user answer the `remaining` and
`needs_user` questions directly, and user-side steps (testing in the app,
review, commits) are named as neither. The first-turn reminder (`create.js`
and the UI's `sessionGoalActions.ts`) carries the same mission and report text.

### Why the prompts never mention the loop continuing the agent

The agent is sent on the whole objective in one run. A promise that the system
will prompt it to continue, per-turn reporting and a count of auto-continuations
all read as permission to stop after one step and hand back a list of what is
left. The continuation stays as the safety net, unannounced. The four report
lines keep their shape because the progress check reads them.

## Recovery after connecting

The loop is event-driven, so an idle event lost while the server or the event
stream was down leaves an active goal without a timer. On every connect of
the global event hub, `recoverActiveGoals` lists the 50 most recently updated
root sessions (`GET /api/session`, global, starts no location) and arms a
kickoff for each one whose goal is active and has no timer or tick. The tick
re-reads the goal from the store and checks the session is idle, so a busy
session or a settled goal costs one read.

## Scoped execution backend

`createSessionGoalRuntime` accepts either the ordinary `buildOpenCodeUrl` and
`getOpenCodeAuthHeaders` pair or `executionBackend: SessionGoalExecutionBackend`
from `backend.ts`. The scoped backend supplies all five required operations:

- `buildOpenCodeUrl(route, directory)` and `getOpenCodeAuthHeaders()` resolve the
  captured HTTP destination and credentials.
- `fetchImpl(url, init)` carries session and message reads, continuation POSTs,
  and every activity-probe read, including active sessions, child lineage,
  background jobs and directory-scoped shells.
- `readObjective(sessionId)` reads the captured objective. Null means unavailable;
  the existing inline objective remains its only fallback. A rejected read ends
  the tick without a write or continuation.
- `listRecoverySessions()` returns records with `sessionId`, `directory` and
  `metadata`, restricted by the caller to its captured scope. Null or rejection
  means unavailable; `[]` means successful empty enumeration. Neither cancels
  already armed ticks or replaces goal state.

The runtime selects the entire backend once per instance. A scoped backend never
falls back to host HTTP, host objective files or the global recovery list.
Ordinary instances retain the existing local defaults, including the newest 50
unarchived root sessions for recovery. The real activity probe and the existing
goal state machine, turn reservation, tail confirmation, pause and rollback remain
shared.

The ordinary session/message request deadline is 10 seconds. Scoped session and
message requests leave that deadline to the captured transport, because its fetch
performs owner admission and Space placement checks before dispatch. The isolated
Space transport starts its own 30-second deadline at dispatch. Activity probes
retain their shared 10-second operation deadline.

`readSessionMetadata` and `persistSessionGoal` stay the existing required wiring
for a working loop. Scoped callers must capture those callbacks to the same
private goal owner, including the conditional and transactional update forms.
Recovery metadata only schedules a tick; the tick re-reads through that owner.
This increment registers no owner and mounts no scoped instance.

Small-model selection, Jev endpoint selection, audit inference and objective
fitting are outside `SessionGoalExecutionBackend`. Transporting a continuation
POST through the captured backend is also not inference authorization. Before
native Bot goals can mount, private goal registration must bind the recorded
Space, root, canonical session, execution directory and logical goal. Every
fitting, audit, fallback and continuation attempt needs fresh private attempt
registration and current-owner inference authorization. Audit admission must
precede both Jev and small-model execution; continuation admission must follow
reservation and the final tail check, returning an unsent reservation on refusal
through the existing interruption transaction. Replayed receipts authorize none
of these attempts. `prepareGoalInCapturedSpace` still needs composition of the
private preparation port with admitted fitting, objective storage and metadata
persistence before prompt dispatch. The native
composer queue remains unmounted.

Web, Electron, hosted mobile and Capacitor use the same server loop and retain
their ordinary defaults. VS Code's extension-only runtime runs no goal loop.

### Why the backend captures transport but excludes checker inference

One captured transport keeps session, activity, objective and recovery reads
within the supplied execution scope without duplicating the loop. Checker
selection and inference require their own private owner and attempt authority;
a transport binding cannot supply that authority.

The captured session/message adapter owns its request deadline because it must
finish owner admission and placement checks before starting isolated HTTP. The
ordinary backend keeps its direct 10-second timeout, and activity probes retain
one deadline across their full read operation.

## Audit admission

`admitAudit: GoalAuditAdmission` is an optional callback supplied by trusted local
server composition to `createSessionGoalRuntime`. It receives the tick's exact
`sessionId` and `directory`, its logical `goal` with the effective objective,
completed `assistantMessageID` and `checker: 'classifier' | 'small-model'`.
`getSmallModelService` receives the same private audit context so a captured owner
can bind stable attempts without parsing the tail again. It is not a model argument, metadata
field or HTTP request option. Production startup does not install it.

Each selected checker attempt awaits its own `{ kind: 'admitted' }` or
`{ kind: 'refused' }` decision. Classifier unavailability or unreadable output
retains the ordinary small-model fallback, which requires a separate admission.
Refusal ends the tick before checker execution, fallback, accounting writes or
continuation. It leaves the goal and audit-failure streak untouched and schedules
no retry. An independently received wake can start another tick. An admission
exception also ends the tick through its existing error boundary, without being
converted to checker unavailability. Existing tick freshness checks surround
admission, asynchronous checker setup and fallback so Pause, replacement or Stop
cannot turn a late admission into new inference.

The runtime also propagates the local `SmallModelAdmissionRefusedError` from
checker setup or generation, and `GoalAuditRefusedError` from a private audit
owner, to the tick's error boundary. Neither becomes
unavailable-checker tolerance, fallback or a retry. A provider error that merely
uses that name remains an ordinary provider failure. After each asynchronous
checker returns, the runtime checks the tick generation and interruption markers,
then re-reads the logical goal id and active status before using the answer or
trying a fallback. This also discards a paused or replaced goal whose metadata
notification has not arrived yet.

Without this callback, ordinary checker selection, fallback, parsing errors and
unchecked-continuation tolerance remain unchanged. This port supplies no private
goal owner, durable attempt record or application authorization policy.

Admission covers one call to the selected checker, not every request its transport
may issue. `small-model/index.ts` retries cold-catalog `ServiceUnavailableError`
with `service: 'plugin'` and matching `ModelNotFoundError` after 0.5, 1, 2, 4, 8
and 16 seconds. Each re-send still needs fresh admission in that transport before
an application requiring exact attempt authority can mount. Its optional
`responseSchema` path can also re-send once for malformed JSON, with the same
catalog retry loop; goal audits do not pass `responseSchema`, so that inner
structured-output retry is not used here. The private `createSmallModelBackend`
port supplies that per-send admission; no native goal composition installs it
yet. The ordinary transport retries remain unchanged.

### Why admission refusal is distinct from checker unavailability

Checker errors permit fallback and one unchecked continuation. Owner refusal
must permit neither, so the audit returns an explicit refusal outcome rather
than null or a checker exception. The existing checkers and `decideProgress`
remain the only audit implementation.

### Private native Bot audit composition

`bots/work-goal-audit-host.ts` composes this existing tick with the actual local
Bot lifecycle, exact captured generation, Space activity/backend and per-request
inference ledger. Host metadata stays authoritative. Its continuation callback
claims the exact reserved operation before a captured SDK prompt, checks current
work/model/generation authority and retains the exact native acknowledgement.
Known-unsent reservation rollback stays with `createGoalInterruptions`.
Pending/uncertain effects remain charged and cannot replay after reconstruction.
This is a bounded private port, without production startup, queue or UI enablement.

`drain()` joins admitted ticks, metadata reads started by status/update events
and the interruption owner's already-running metadata writes.
Stop clears existing timers and cancels pending transitions;
drain still waits for writes admitted before Stop. No retry policy or timer is
added by this lifetime tracking.

## Known-unsent continuation outcomes

`dispatchContinuation: GoalContinuationDispatch` is an optional application-owned
runtime callback. It receives `sessionId`, `directory`, the reserved `goal`, the
shared composed `text`, a live `isCurrent()` predicate, an interruption-owner
`signal` and `submit()`.
The predicate includes interruption, replacement and stop. A captured native
dispatcher checks it after transport preflight at its native HTTP boundary and can submit the shared text
through its own admitted SDK client to retain a native acknowledgement.
The existing interruption owner aborts this signal on user interruption,
notified replacement/Pause and runtime Stop, and releases the controller when
the reserved send settles. The private transport forwards it to native HTTP;
the ordinary submit callback retains its existing backend behavior.
It runs only after the existing reservation and final message-tail
check. The default calls `submit()`, which uses the instance's selected backend.
No HTTP response, session content or generic exception produces a refusal result.

`continuation.ts` owns prompt construction and dispatch assembly. Its
`createGoalContinuation` binds the selected backend request and owner dispatch
callback, while the runtime retains reservation, tail confirmation and refund.
The `GoalContinuationDispatch` type remains available through `runtime.ts`.

The callback may return `{ kind: 'known-unsent' }`, typed as
`KnownUnsentContinuation` in `interruption.ts`, only when it knows it has not
submitted the continuation. Returning void or throwing leaves the reservation
charged, including failure before submission when the callback has not certified
non-dispatch. A submitted request with a lost acknowledgement stays uncertain.
This port supplies no inference authorization itself and changes no checker.

`sendReserved` returns that explicit outcome and uses the existing rollback
transaction to subtract only the reserved turn. The transaction checks the
logical goal id, current reserved count and the tick's replacement marker at
write time. Pause and edits retain their current fields. A notified replacement
or Resume that resets the turn count invalidates the old refund, including a
queued update whose transaction runs later with the same count. A failed refund
uses the existing persistence retry; it never retries the refused inference.
The runtime suppresses its audit-failure recheck after a known-unsent outcome.
Only an independently received goal/status/recovery wake may start another tick.
Moved-tail and failed-tail-read accounting retain their ordinary behavior.

### Why refusal uses a private result and not a caught error

An exception cannot prove whether a request reached execution. Only the
application callback that owns dispatch can certify known non-dispatch, so a
refusal returns an explicit result while generic errors keep the charge.

### Why refund safety requires the current owner generation

The existing generation is in memory: `notifyGoalChanged` marks an active tick
as replaced and cancels a pending refund on replacement or a zero-count Resume.
The metadata transaction checks that cancellation again before committing.
Callers must route those changes through this owner. An unobserved reset that
reuses both the same goal id and reservation count cannot be distinguished from
the original reservation by persisted metadata alone. Multiple independent
owners and restart recovery therefore need private goal/attempt generation
registration before mounting. This increment adds no durable reservation id.
Shutdown before the callback returns keeps the turn charged; shutdown during
a pending refund cancels its local retry. A crash can likewise retain an unsent
charge. Safe post-restart repayment is not established by this port.

## UI consumers (packages/ui)

- `lib/sessionGoalMetadata.ts` — payload parsing/types.
- `lib/sessionGoalActions.ts` — create/edit/pause/resume/clear via
  `patchSessionMetadata`; `lib/sessionGoalPresentation.ts` — status
  colors/labels shared across surfaces.
- `stores/useSessionGoalArmStore.ts` — the "next prompt starts a goal" flag,
  consumed by `sendMessage` in `sync/session-ui-store.ts` (works for drafts).
  A parallel launch reads it too and gives every lane its own goal
  (`lib/multirun/DOCUMENTATION.md`).
  Armed slash commands resolve their authoritative command template and apply
  OpenCode argument expansion (`$ARGUMENTS`, positional placeholders, or the
  implicit argument suffix) for the audit objective before goal metadata is
  written and before `session.command` dispatch. If command details cannot be
  loaded, the raw invocation remains the objective rather than blocking command
  execution.
- `hooks/useSessionGoal.ts` — live goal state.
- `components/chat/SessionGoalButton.tsx` — composer target button
  (arm / status color / cancel confirm); `SessionGoalRow.tsx` — goal row
  among the composer's top rows; `SessionGoalDialog.tsx` — manage dialog
  (edit/pause/resume/complete/clear).
- Sidebar glyph next to the date in `SessionNodeItem`.
- `components/sections/openchamber/SessionGoalCheckerField.tsx` — Settings →
  Chat → Goal: Jev or the small model checks progress
  (`sessionGoalChecker`). Without a classification provider the Jev chip is
  disabled and the small model shows as chosen, matching the server.
  `useGoalCheckAvailable` (`hooks/useSessionGoal.ts`) gates arming a new goal
  on either checker being able to run.

## Scheduled goals

Scheduled tasks can run as goals: `execution.goalEnabled` (+ optional
`execution.goalTokenBudget`) on a task makes the scheduled-tasks runtime
write the goal into OpenChamber's session metadata store through the
`persistSessionGoal` seam `server/index.js` hands it (objective = the expanded
task prompt; v2 `CommandInfo` carries no template, so a slash command's
objective is its raw invocation) and attach the goal-mode intro part to normal
prompts. The store write is what arms the loop (`notifyGoalChanged`).

## CLI-created goals

`openchamber session create --prompt <text> --goal` uses the explicit
`POST /api/openchamber/sessions` orchestration route. The server creates the
session, fits and stores the expanded prompt as its objective, patches active
goal metadata, appends the synthetic goal reminder, and only then dispatches
the prompt. `--goal-token-budget` applies the same optional budget contract as
scheduled goals. Slash commands retain command dispatch semantics and cannot
carry the synthetic prompt part. Their command template with OpenCode argument
expansion becomes the audit objective; goal metadata
is still installed before the command runs. A missing command template falls
back to the raw invocation.

`openchamber session send --goal` and `openchamber session fork --goal` use
the same server-owned prompt orchestration. Send installs a fresh goal on the
target session; fork first uses the official OpenCode fork operation (at the
optional message boundary), then installs the goal on the new session. Both
preserve the objective-file-before-metadata and metadata-before-dispatch
ordering used by create and scheduled goals.

## Limitations

- Native Bot goal inference has no mounted current-owner admission authority.
  The private `bots/work-goal-inference.ts` adapter supplies admitted small-model
  fitting/audit attempts. `bots/work-goal-lifecycle.ts` now owns private local
  transitions and metadata recovery; its runtime and UI composition remain unmounted.
  The optional audit admission and known-unsent continuation ports are unmounted;
   small-model inner retries still need composition of transport admission. The native composer
  queue stays unmounted and its Space goal preparation refuses activation.
  Existing goals are not protected by that queue refusal. See *Native Bot
  admission blocker*.

- If goal metadata cannot be read or saved at retry exhaustion, settlement
  cannot be persisted or notified. The tick logs the failure and stops until
  another event or Resume arms it.

- If the server stops after reserving a continuation turn and before the
  reservation can be rolled back, the saved count can include an unsent turn.
  A failed rollback retries while the server runs; the retry is not persisted.

- Web-server feature: VS Code (extension-only) renders goal state via
  `session.updated` but does not run the loop.
- A goal on a session with no assistant reply yet starts after the first
  user exchange completes (there is no reply to audit before that).
- `tokensUsed` only counts completed assistant messages seen within the
  40-message fetch window per tick; extremely long busy stretches between
  idles undercount (acceptable: budget is a guardrail, not billing).

## Decisions

### Native Bot admission blocker

Host work can use `botsHost.assertSessionInference`, whose private work owner
checks current Bot enablement, project access, placement, canonical session and
archive state and refreshes permissions. That owner is absent inside a Space.
The child's automation marker describes work but cannot establish private
ownership, and a missing owner cannot mean that native work is ordinary work.

The existing work inbox accepts auxiliary creation only. Its inward pull and
settlement transport protects host execution through the host's private binding;
it supplies no fresh owner authority for child inference. Settled replies replay
after restart. The child API token is readable by the agent, so authenticated
child HTTP alone cannot distinguish an owner admission from an agent request.
Reusing a settled success as permission would also outlive a revoked grant.

Composition therefore needs a separately agreed goal-specific owner capability
through `bots/host-child.ts`, `bots/work-sessions.ts` and `server/runtime.ts`.
It must bind the recorded Space, root, session, execution directory, logical goal
and individual audit or continuation attempt. The owner must resolve private
authority afresh at execution; a wake hint or retained receipt grants none.
Audit admission precedes checker inference, including fallback inference.
Continuation admission follows reservation and the final tail check. Refusal
must stop inference and return an unsent reservation through the existing
interruption transaction, preserving concurrent Pause, Resume or replacement.
Authority failure must remain distinct from idle activity and checker failure,
whose ordinary policy permits an unchecked continuation.

Until that capability is composed and tested, queue enablement remains blocked.
The remaining preparation composition is `prepareGoalInCapturedSpace`: perform the
ordinary `createSessionGoal` fitting, objective-file write and metadata persistence
through its private preparation dependencies inside the captured Space, using its
captured provider and admitted access, before
briefing or prompt dispatch. Metadata persistence alone omits fitting and local
objective storage. Ordinary host and Space goals and legacy Bot flows retain
their current behavior. Web, Electron, hosted mobile and Capacitor share this
server boundary; VS Code runs no goal loop.

### Why objective content includes JSON values

The HTTP route passes JSON `content` through to objective storage. Storage keeps
the existing `String(content ?? '')` coercion, including numbers, booleans,
arrays and objects, before trimming and clamping. Session-id validation runs
before content coercion or filesystem access. The key guard also rejects
non-string values received from JavaScript callers.

### Why creation preserves unchecked objectives and warning causes

Creation coerces its objective with `String(objective ?? '')` before fitting it.
Warning causes retain arbitrary thrown values and the existing `message || cause`
logging fallback. The persistence callback's return value is ignored, but its
completion is awaited before the goal is returned. Small-model generation owns
the string contract for distilled text and accepts the existing `sessionID` and
omitted options.

### Why the loop checks fields at their point of use

OpenCode responses and events supply JSON; the metadata store supplies a loose
object whose nested values still need checking. Invalid goal counters use the
existing defaults. Message completion comparisons still coerce wire values as
JavaScript numeric comparisons do, while token counts require finite numbers.
OpenCode sends message pages newest first; the loop projects and reverses them
before accounting. The event bridge translates `session.execution.interrupted` to a
`session.idle` event with `aborted: true` before the loop sees it.

An assistant's structured error starts with `name` from OpenCode's `type`;
an explicit wire `name` can override it. A missing `trim` gives an empty name,
a present non-callable `trim` fails the tick, and a callable `trim` runs with
the original receiver. Its result stays unchecked until the loop compares it
with known error names or turns it into a reason string.

### Why objective routes use the shared HTTP contract

The route registrar needs only three registration methods, session-id parameters,
JSON request bodies and JSON responses. These types come from
`../shared/http-contracts.js`. JSON object bodies supply `content`; primitive and array
bodies supply no content, matching property access on parsed JSON. Error fields
remain unknown because caught values do not guarantee a status code or message
type; status coercion and the original message fallback remain at the boundary.

### Why quiet windows still require live checks and not elapsed-time assumptions

Quiet windows coalesce status bursts and duplicate updates; they provide no
race guarantee. Resume uses a short delay because live activity and tail checks
still prevent a continuation over a busy session.

### Why bounded shell waiting and not indefinite waiting

A round waits for its background commands because their results wake the session
and an early audit can prompt over unfinished work. A command still running after
30 minutes is likely a server, so the loop audits the turn as it stands; goal
instructions require stopping commands that never finish before each final report.

### Why accounting persists before prompting and not after

The accounting write precedes the prompt so a failed prompt leaves a saved turn
count and waits for another idle tick. Reversing the order can double-charge a
turn. A fresh tail read after the audit drops a continuation if the user sends
another message meanwhile. A continuation the user stopped before it was sent
returns its reserved turn inside the metadata write queue, so it does not
overwrite a concurrent pause; any other dropped continuation keeps its turn.

### Why a Resume ignores the interruption of an execution paused before it

OpenCode acknowledges an interrupt before cleanup ends and reports it at
settlement, which can land after the user already clicked Resume. A Pause made
while the session was busy marks the stop as in flight; a Resume before
settlement supersedes it, and the late interruption is dropped. Any execution
started after Resume clears the mark, so a newer Stop always pauses. Matching
by time instead fails because the event carries only its settlement time.

### Why failed session and activity reads retry before blocking

Session and activity reads retry so a transient transport failure does not
leave an active goal without a scheduled tick. Separate counters let a successful
session read reset its failures without erasing repeated activity failures.
The bounded backoff allows
recovery without sending a continuation from unknown state. At exhaustion, the
runtime attempts to block with a resumable reason because an unscheduled active
goal or an endless retry gives the user no explanation for the stopped turns.

Retry settlement passes a write-time predicate through `persistSessionGoal`.
The server checks it inside the metadata store's existing per-session write
queue, so a queued pause, clear, completion or replacement cannot be overwritten.
The predicate also rejects a retry window invalidated by a goal change, session
status event, user abort or runtime stop.
A rejected write returns `false` and emits no settlement notification. Direct
OpenCode writes outside this store still lack a cross-process compare-and-set.
