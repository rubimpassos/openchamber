# Bot attention adapter

## Ownership

`createBotAttention({ notify })` implements
`attention.sync({ projectId, item, critical? })` for the coordinator.
`createBotsHost` injects the existing notification runtime's `notifyBotAttention`.
That runtime owns native/UI emission, focus and settings, enterprise redaction,
web push and phone delivery.

The Bot item snapshot owns durable attention. Existing Bots routes expose
`needs-you` and `waiting-answer`, including items without a stage session.
Needs-you views read those snapshots and existing Bot invalidation events.
No notification-center store, route or replacement durable registry exists.

`notify(payload)` receives `kind`, `priority`, `requestId`, `action`, `title`,
`body`, `sessionId`, `directory` and `critical`. `requestId` is the item ID.
The local navigation target is `{ type: 'bots', projectId, itemId }`.
Directory is the recorded worktree, when available. Fixing, investigation and
judge are the session fallback order. Web, Electron, hosted mobile and Capacitor
share this contract. VS Code has no Bots runtime.

## Invariants

- Every sync validates the explicit item. Missing items and failed store reads
  have no authority to clear durable attention.
- A changed needs-you or waiting-answer item requests an alert. Unchanged live
  syncs emit nothing. Explicit critical reports request an alert in any state.
- Progress clears live alert deduplication for that project and item.
- Delivery failure rejects sync and leaves the committed item intact. The next
  sync retries the alert. Delivery cannot clear or resolve item state.
- Alert deduplication is process-local and keyed by project and item. Restart
  recovers authoritative item state and may announce a pending request again.

## Decisions

### Why delivery is injected

The existing notification runtime owns transport, redaction and user settings.
An explicit host operation keeps Bot state independent of credentials and
network delivery.

### Why pending attention stays in the item

The coordinator already persists the state and wait reason before delivery.
A second durable notification record duplicates that authority and can disagree
with it after a partial failure or restart.

## Validation

`attention.test.js` drives disk-backed item persistence, sessionless alert
targets, live deduplication, failure retry, project isolation and progress.
`attention-driver.mjs` independently exercises the persisted waiting item across
a fresh store and resolution through its state transition. Host process drivers
read the same authenticated item routes used by Bots.
