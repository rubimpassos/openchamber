# Bots client contracts

## Ownership

This module owns the typed public Bots configuration, item and identity schemas,
and bot-session membership. `../botsApi.ts` parses the server routes and
`../botsRuntime.ts` supplies their runtime lifetime. Components own presentation;
the server schemas and routes under `packages/web/server/lib/bots` own writes
and execution authority.

`artifacts.ts` parses durable evidence/decision metadata and opaque HTML/OpenUI
snapshots. Its list and payload reads use the same Bot runtime lifetime and
authentication. A render result's artifact ID identifies the same payload in
chat and the work record. Artifact interaction intent grants no right to answer;
the existing page and later-page owners retain that authority.
`fetchNativeBotArtifact` reads the page a native work chat retained from
`GET /api/bots/work/:sessionId/artifacts/:artifactId`. The request names the
work chat and the artifact and nothing else: no project, item or Space.

## Invariants

- Requests use `runtimeFetch` for the selected server's URL, authentication and
  relay transport. VS Code is rejected before a request is sent.
- A runtime switch aborts the previous lifetime before endpoint credentials
  change. A new lifetime is published only after the replacement endpoint is
  installed. Even an A-to-B-to-A visit retires A's original requests.
- API failure throws; it never becomes successful empty config or items.
  Responses are parsed at the boundary. Identity schemas discard secret-bearing
  fields, and request errors expose a code rather than an upstream error body.
- A failed artifact read shows one of three causes, picked by `botArtifactFailure`
  from where the request failed and from nothing the response or the transport
  said: `network` when the request never got an answer, `unavailable` for a 503,
  `failed` for every other status, a body that does not parse, a snapshot of
  another call and any error the boundary did not raise. An aborted request
  keeps its abort and is never reported as a network failure.
  Mounted resource state retains only that closed cause, never the rejected
  object or its transport details.
- A native page's metadata and reference have their own strict schemas. Their
  `source` is exactly `{ sessionId, messageId, callId }`, `requirement` is
  required, and a reference's publication is `captured`. A legacy producer in a
  native answer, or a native source in an item's answer, fails the parse. The
  native read carries a version-1 page payload and no question state.
- A native read that answers 404 is repeated after 250, 500, 1000 and 2000 ms,
  five reads in all, before it fails. Every other failure fails at once, and an
  aborted lifetime ends the wait.
- Config writes contain editable fields only. Identity POST sends the raw
  definition; PUT sends `{ definition, expectedRevision }`; DELETE sends
  `{ expectedRevision }`. Secret-bearing resolution is server-only.
- Jira OAuth service identities use `kind: 'jira-oauth'` and write exactly
  `{ kind, label, site, cloudId, clientId, clientSecret }`. The site is the canonical
  `https://<tenant>.atlassian.net` origin, `cloudId` is a UUID string and `clientId`
  is nonempty. Public responses retain the kind, site, cloud ID and client ID;
  client secrets and tokens are discarded. Existing Jira account/service kinds
  retain their email and API-token write contracts.
- Optional `space` options contain exact network and explicit provider references.
  Strict nested parsing rejects typed secrets and URL credentials. Missing options
  grant nothing; disabling isolation retains the configured references.
- `definition.discord.channels` defaults to `[]` for existing definitions and
  contains at most 100 unique `{ guildId, channelId }` pairs. Both IDs remain
  decimal strings and use the server's snowflake constraints. No channel is
  inferred from the bot identity or from a global default.
- Item detail is `{ item, reports, snapshot, sessionDirectories }`; archive is `{ items }`. The root
  snapshot is `{ config, revision, items, presets }`. Item answers preserve their
  client event ID on retry so the server can deduplicate them.
- `item.branch` is the private checkout ref. Optional `publicationBranch` is the
  server's immutable reserved remote ref. Existing items omit it. Both fields are
  read-only client projections; the private server owner grants publication.
- `item.conversation` is `{ sessionId, directory, createdAt }`, the item's one root
  conversation, separate from `sessions.investigation|fixing|judge`. Older items
  omit it. `ensureBotConversation` POSTs `items/:itemId/conversation` and parses
  `{ conversation }`; the server answers idempotently, and a failure throws. The
  client never derives a conversation from a stage session or a worktree path.
- `definition.projects` maps project IDs to `read | pr | merge`; `definition.artifacts`
  lists `{ id, label }` the bot must present. Artifact metadata carries the optional
  `requirement` it presents. `fetchBotChats` returns one bot's main chat, project
  access and work items across projects; `takeOverBotItem` returns the released
  worker session. A new work chat instead carries `automation.role: 'work'`
  with its bot, project and main conversation IDs on the session record. Its
  ordinary session snapshot and pending requests drive the sidebar and chat.
  Affiliation is for presentation; only the server's private binding grants
  authority.
- `tokens.conversation` is optional so records written before conversations parse.
- Item detail may carry `questionKey`, the coordinator question the item waits on.
  The answer action sends it back only when the detail reported one.
- `definition.avatar` is an optional, nullable `data:image/(png|jpeg|webp);base64`
  thumbnail of at most `BOT_AVATAR_MAX_CHARS`. It travels inside the definition
  with name and mission; `null` records a removal. The server repeats the check
  and inspects the bytes. No avatar URL is ever fetched.
- `sessionDirectories` maps session IDs to nonempty server-captured addresses.
  A missing field defaults to an empty map for older servers. Malformed entries
  fail the read; item worktrees never supply missing session addresses.
- Membership comes from the native main and work markers or the legacy item's
  stage and conversation markers. The same view follows native and operator
  parent links to descendants. Bot sessions stay out of the ordinary project
  lists.
  Titles, worktree paths and persisted activity are not membership evidence.
  Same-ID metadata replacements are re-evaluated, and malformed parent cycles
  terminate without inventing an owner.

## Decisions

### Why shared membership and not separate sidebar heuristics

Desktop and mobile must exclude the same bot hierarchy from ordinary project
and In work groups. A single metadata selector also resolves live requests on
unmarked descendants without treating every scheduled session as a bot.

### Why a native read waits on a 404

A work chat's result names its capture as soon as the Space recorded it. The
host attaches that capture afterwards, on a wake nobody awaits, and its read
route answers 404 for a capture it has not attached. A page that does not wait
for an answer settles within that window, so failing on the first 404 put a
failure row where the page had just been drawn. No event tells the client when
the host has attached a capture, so the read repeats within a bound. A page the
host never attached still fails, a few seconds later.

### Why parsed public responses and not secret-bearing identity models

The UI needs immutable IDs and revision references, never credential values.
Separate public schemas keep accidental extra response fields out of component
state while the server remains responsible for never returning those values.

### Why a separate Jira OAuth kind

OAuth service accounts require a cloud ID and client credentials. A separate
kind preserves existing email/API-token identities and lets the shared Jira
picker accept both through its `jira-` kind prefix.
