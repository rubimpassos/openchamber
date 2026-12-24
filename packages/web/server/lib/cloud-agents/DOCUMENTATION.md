# Claude Code cloud runs

## Ownership

Owns handing one task to a Claude session in Claude Code cloud and reading its
report back: whether the user turned that on, which environment and model a
run gets, how the project's commits reach it, and what its log says. An agent
starts a run with `cloud.run` (`../openchamber-control/waits.ts`). Waiting for
it and waking the session belong to `../extension-waits/DOCUMENTATION.md`, the
Settings section to
`packages/ui/src/components/sections/machines/CloudAgentsSection.tsx`.

`index.ts` wires the parts, `runtime.ts` holds the rules. State is one private
file, `<data-dir>/cloud-agents.json`.

## Invariants

- Everything Claude's cloud is asked goes through the user's own `claude`
  program. OpenChamber never reads, stores or sends its sign-in: Anthropic's
  terms forbid other products to handle claude.ai credentials. Variables that
  would switch `claude` to an API key are left out of its environment, because
  the cloud takes a claude.ai account only.
- Off until the user turns it on. Turning it on needs a claude.ai sign-in and
  at least one environment. Enterprise mode refuses every entry, a check of a
  run already going included, with 403 `enterprise_mode`; only the removal of
  a branch still goes through.
- A run works on a commit. The checkout's `HEAD` is used as it is when a ref of
  `origin` contains it, other runs' branches aside. Otherwise the commit goes
  to a branch of its own, `claude/oc-<8 hex>`, and never to one the user has.
  That push sends the commit only, whatever `push.followTags` says, and runs
  the project's pre-push hook, which Git LFS needs. Files that are not
  committed refuse the run unless the agent passes `allowUncommitted`.
- The module deletes only branches that match that name and that it pushed
  itself, after a refused start and once the wait ends, and only while the
  branch still points at the pushed commit (`--force-with-lease`). Files the
  run put there are the session's, read or not. A branch that could not be
  deleted stays in `endedBranches` and is tried again when a later run ends.
  So does the branch of a start whose answer got lost: that run may be going.
- A run remembers the repository's common git directory, because the worktree
  it started from can be gone when it ends. A branch that cannot be looked up
  within 30 seconds does not hold back the report.
- Each computer has one stored routine, `OpenChamber (<host name>)`, created
  disabled. A run rewrites it and fires it, so those two calls are serialized:
  a second task in between would run under the first one's name. A routine the
  user deleted (404) is made again.
- Runs cannot be stopped from here. `claude` has no command for it, so Stop
  ends the wait and the run goes on; the user stops it on its page.

## What the cloud answers with

`claude mcp serve` offers `RemoteTrigger`. `get_run_log` returns a condensed
log: one event per line, oldest first, the newest 200, with line breaks
removed and each text cut. `run-log.ts` reads three things from it:

- The run is over when a `result` event is followed by no other `user`,
  `assistant` or `tool_use` event. A stop hook can make the session go on after
  a first result.
- The report is the last assistant message that starts with `REPORT:`. The
  text of `result` is cut at 1000 characters, an assistant message at 2000, so
  the prompt (`task-prompt.ts`) asks for that message and for `¶` before each
  point, which becomes a list line again.
- `system/model_fallback` is passed on with the report. The cloud answers an
  unknown model with another one and says so only there.

There is no command that lists environments. `environments.ts` runs
`claude -p "/schedule list"` with a budget too small for a model call, reads
the names from the transcript that command writes, ends it as soon as they are
there (it can stay open for over a minute) and deletes the transcript.

`projects()` finds out whether Claude can open a repository by rewriting the
stored routine for it without firing it: a repository it cannot open answers
403 with `repo_access_denied`. A positive answer is kept until the server
restarts.

## Routes

| Route | Purpose |
|---|---|
| `GET /api/cloud-agents` | On or off, the sign-in, environments, default environment and model |
| `PUT /api/cloud-agents` | Change any of `enabled`, `environmentId`, `model`, `project { directory, environmentId }` |
| `POST /api/cloud-agents/environments` | Read the environments again |
| `GET /api/cloud-agents/projects` | The projects on GitHub, one row per repository: access, main branch and its protection, chosen environment |

They exist where an OpenChamber server runs with its own machines
(`../nodes/wiring.ts`); VS Code and a server inside an isolated space have
none.

## Tests

`runtime.test.js` runs the module against a stand-in `claude` program
(`fake-claude.test-support.js`) and real git with a local bare repository in
GitHub's place. What the real cloud answers was read from real runs; after a
change to `run-log.ts`, `task-prompt.ts` or `routine-client.ts`, prove it with
a real run.
