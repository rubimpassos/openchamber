# Reviewed bot creation

## Ownership

`setup-agent.ts` owns the ordinary session's bounded, in-memory proposal registry.
`setup-owner.ts` owns app review and creation. Definitions remain owned by
`config.ts`; setup appends through its revision-guarded `createDefinition`.
There is no second bot configuration file or approval field in an agent action.

The managed `openchamber_bot_setup` tool is available with session-control tools.
`setup.catalog` returns registered projects and existing identity references
limited to ID, label, kind and revision. `setup.prepare` accepts only name,
mission, project IDs with access, and existing identity IDs with revisions.
Both recheck the control-tool setting and canonical session before inventory
reads. Native and metadata-linked child sessions, recorded Bot sessions, Bot automation metadata, archived
sessions and servers inside any Space are refused. No proposal writes a
definition, a schedule, an item, a project setting or a message.

The app uses `POST /api/bots/setup/review` with the proposal ID and its tool
session/call IDs. The owner snapshots the validated proposal, definition and
current definitions revision under a review ID. It reuses that review at the
same revision and reports a bot that was already created. The Bot editor's native
review shows name, mission, project paths and access, identity references and manual
scheduling. Its Create bot button posts only that review ID to
`POST /api/bots/setup/create`. The agent callback has no create or approve action.
Owner routes reject the managed child bearer token as approval.

Web and Electron use these owner routes. Hosted mobile and Capacitor use the
same routes and native dialog. VS Code explicitly reports `bots_unsupported`.
External OpenCode processes receive no managed tool injection. An ordinary
Space returns `BOT_SETUP_PLACEMENT_UNSUPPORTED`, without a host fallback.

Behind a front door, preparation runs on the agent server. The owner pulls one
proposal through the authenticated, read-only
`/api/openchamber/bot-setup-agent/proposals/:id` transport. The front door
refuses that private namespace to app clients. Public `/api/bots/setup/*`
stays owner-local even with a selected Space directory. Proposal data is parsed
again on the owner; it never grants execution or approval authority.

## Invariants

- A proposal is immutable at its session/call identity. Repeating that call with
  changed input fails; overlapping copies reserve one in-flight proposal before
  any inventory read. Reads return detached copies.
- `setup-membership.ts` reads current and archived item sessions and immutable
  session-creation receipts. A terminal or superseded worker stays a Bot session
  after restart and after mutable OpenCode metadata is cleared. The active
  dispatch map supplies no eligibility authority.
- Approval rechecks existing project IDs and paths, and identity kinds and
  revisions. Deleted or replaced references refuse creation.
- A reviewed definitions revision must still match inside the canonical
  definitions file lock. An intervening edit is preserved; the person closes
  the review and reviews again.
- Each proposal has one stable bot ID. Concurrent or repeated commits of a
  review share its result, and separate reviews cannot create a second copy.
- A successful create appends one definition with manual source and schedule.
  It does not synchronize schedules, pump the coordinator, open a main chat,
  admit work, or dispatch a provider operation. Existing execution checks apply
  when the person later starts work.
- A failed definition write retains the previous file through the canonical
  atomic-write owner. No setup approval or job is persisted separately.
- Proposals and reviews are bounded to 200 each and disappear at server
  restart. A missing proposal requires preparing it again; it is never rebuilt
  from model-supplied configuration at commit.

## Decisions

### Why creation has a separate owner operation

The ordinary definition editor saves a complete list and reconciles execution.
Setup only appends the exact reviewed definition at its captured revision, so
approving a proposal cannot start existing queued work or overwrite other bots.

### Why review is a native app action

The model can supply every input of its own tools and rendered pages. A native
editor review followed by a user-authenticated app request keeps acceptance
outside that input and commits only the immutable owner snapshot.

### Why the owner pulls a proposal

The separate agent has no callback into owner authority. A bounded pull during
an explicit app review preserves that direction without introducing a worker
channel into the owner or routing setup from a Space.

`setup.test.js` exercises the real definition and identity stores, HTTP tool
authentication, review/create routes, revision conflicts, reference deletion,
unsupported placements, immutable input, settings preservation and the
front-door route gate. The UI's `BotSetupCard.test.tsx` checks explicit review
and creation plus a stale revision retaining its review.
`setup-membership.test.js` exercises retained worker membership through the
agent action with real current and archived Bot stores.
