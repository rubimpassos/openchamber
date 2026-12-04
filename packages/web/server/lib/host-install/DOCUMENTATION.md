# Host install module

The host install puts OpenChamber on a Linux host with systemd as a system
service, from one root command:

```bash
curl -fsSL https://raw.githubusercontent.com/rubimpassos/openchamber/main/scripts/install.sh \
  | sudo bash -s -- --host --owner <account> [--port 3000] [--host 127.0.0.1] [--repo owner/name]
```

Fresh installs separate the human, front door and agent accounts. Existing
installs retain their account mode until an explicit `install --separation`.
`--no-separation` selects the original single-account mode on a fresh install.
The protected MCP service and root updater keep their own identities.

## Ownership

- `host.js` runs as root and orchestrates install, update, rollback and removal.
  `host-deploy.js` owns promotion and restoration of code, units and account mode.
  `host-package.ts` owns staging and sealing the release package;
  `host-rollback.js` restores a prior package's account mode and units.
- `accounts.ts` owns account provisioning and account-mode compatibility.
  `host-units.ts` owns systemd text; `host-support.ts` owns privileged operations
  injectable into the fake system used by the tests.
- `migrate-accounts.ts` emits `migrate-accounts.js` and owns first-separation copies
  and the migration journal. Its `migration-copy`, `migration-projects`,
  `migration-queue` and `migration-worktrees` helpers retain the same copy, split
  and retained-path operations. `migration-types.ts` supplies their type-only
  contracts, including pending service identities accepted only during dry-run.
  `migration-records.ts` emits `migration-records.js` and validates version-1 migration records using Node alone;
  it preserves raw records and leaves runtime normalization to the data owner.
  `bot-migration-access.ts` emits `bot-migration-access.js` and owns the offline,
  exact-path grants for retained Bot checkouts and their captured Git directories.
  `bot-migration-access.types.ts` defines its reviewed mapping, account input and
  access-report contracts without adding runtime imports.
   `root-commands.ts` consumes hostd's passkey and project-sharing APIs in-process.
  `backup.js` prepares SQLite snapshots; `agent-link.js` owns token files;
  `agent-docker.js` provisions the agent's optional rootless Docker.
- `host-paths.ts` owns live paths and the injected disk-root layout;
  `host-files.ts` owns atomic root-file writes, JSON reads and command links.
  `host-inputs.ts` owns the installer's Node-only input guards and coded errors.
- `release.ts` finds a release's web package on GitHub and downloads it,
  checked against the SHA-256 digest GitHub records for the asset.
- `main.js` is the command line `scripts/install.sh --host` and the updater
  unit run.
- `managed.ts` runs as the owner, in the server and the CLI. It resolves the
  package root from its manifest so source and emitted layouts identify the
  same host install. Its update request carries no content; the root updater
  chooses the repository from the host configuration.
- `scripts/install.sh --host` bootstraps a host with no OpenChamber: it
  downloads and verifies the package, unpacks it as root and hands it to
  `main.js install`.

## Layout

Published code runs from `build/bin` and `build/server` inside the installed
package. Promotion requires the emitted installer, CLI bootstrap and runtime,
server bootstrap and runtime, hostd entrypoint, OpenCode installer, and protected
MCP installer, service and relay entrypoints. The front door, agent, hostd,
updater, OpenCode installer and protected MCP source all use that layout.
The command link moves between the emitted and legacy layouts on update and
rollback. Saved units and the legacy protected MCP source remain usable when
restoring an older deployment; an unrelated command link is never replaced.
The root wrapper selects an emitted installer from `current` or `previous` before
falling back to legacy code. The updater uses the physical emitted package path
and retains that command when restored unit text came from a legacy deployment.

| Path | Owner, mode | What it is |
| --- | --- | --- |
| `/usr/lib/openchamber/<version>-<random>/node_modules/@openchamber/web` | `root:root`, `0755`/`0644` | Installed package; `current` and `previous` link to these directories |
| `/etc/openchamber/host.json` | `root:root 0644` | Human owner, repository, listener, updates, protected MCP, `separation`, and `skipVersion` after a rollback |
| `/etc/openchamber/previous-deployment.json` | `root:root 0600` | Prior package directory, account-mode config and unit text for manual rollback; no env secrets |
| `/etc/openchamber/openchamber.env` | `root:root 0600` | Environment for OpenChamber, such as `OPENCHAMBER_UI_PASSWORD` |
| `/etc/openchamber/agent-link.env` | `root:root 0600` | Agent loopback URL and token consumed by the front door |
| `/etc/openchamber/agent.env` | `root:root 0600` | Matching server password, agent mode, relay disabled |
| `/var/lib/openchamber-host/requests/` | front door, `0700` | Where OpenChamber drops the empty `update` request file |
| `/var/lib/openchamber/` | `openchamber`, `0700` | Front-door home, with authoritative data in `.config/openchamber` |
| `/var/lib/openchamber/migration.json` | `root:root 0600` | Source, target, class and outcome of each migration entry |
| `/home/<owner>-agent/` | agent, `0700` | Agent's own data, OpenCode, tools and rootless Docker |
| `/etc/systemd/system/openchamber.service` | `root:root 0644` | Front door; original mode runs as the human |
| `openchamber-agent.service` | `root:root 0644` | Agent-only API server on loopback; separate mode only |
| `openchamber-hostd.socket`, `.service` | `root:root 0644` | Root operations, activated through a socket owned by the front door |
| `openchamber-updater.service`, `.timer`, `.path` | `root:root 0644` | The updater, its daily timer and the request trigger |
| `/usr/local/bin/openchamber` | link | The installed CLI, unless that name was already taken |
| `/usr/local/sbin/openchamber-host` | `root:root 0755` | Root installer CLI using the trusted Node toolchain and live current package |

## Accounts and systemd

`owner` always names the human who owns projects. With separation enabled,
`separation` names `{ frontDoor: 'openchamber', agent: '<owner>-agent', agentPort: 41890 }`.
`--agent-user` and `--agent-port` override agent defaults during installation.
The installer refuses root, reused identities and conflicting homes. An existing
`openchamber` account must have home `/var/lib/openchamber` and a nologin shell.
An existing agent account must be a regular account (uid 1000 or more) whose home
lies outside the human's home, the front door's home and the system folders.
Neither may be in a group that is root by another name (`ROOT_EQUIVALENT_GROUPS`
in `accounts.ts`: sudo, docker, lxd, disk, shadow and the like); hostd's
`separation()` checks the same groups before it allows root spaces.
The agent has a locked password and bash; missing subordinate IDs are reported.

The front door starts only behind its UI password. An install with separation
that finds neither `OPENCHAMBER_UI_PASSWORD` nor `OPENCHAMBER_UI_PASSWORD_HASH`
in `openchamber.env` asks for a new one at the terminal, twice and without echo,
or reads it from stdin with `--ui-password-stdin`, and appends only its scrypt
hash to that file. It opens `/dev/tty` by name, because under `curl | sudo bash`
stdin is the script. Without a terminal and without the flag it refuses with
`ui_password_required` before any account or file changes; automation puts the
hash of `openchamber hash-password` into the file first. A rollback to one
account keeps the hash, so the restored server asks for the same password.

The front door runs with a system-only PATH, `ProtectHome=tmpfs`, private tmp,
`NoNewPrivileges=yes`, `ProtectSystem=full` and umask 0077. Its data-directory
in the later `agent-link.env` overrides a former human data path in
`openchamber.env`, following systemd's environment-file precedence. It wants
the agent unit and hostd socket. The agent unit has its own HOME/PATH, private
tmp, invisible other processes and explicit inaccessible paths for hostd,
front-door data/env and MCP administration. Its subject socket is a read-only
bind at `/run/openchamber-mcp`. DAC protects these boundaries even for processes
the agent starts outside its service.

Protected MCP installs with `engineUser=<agent>`, `adminUser=openchamber` and
`engineUnit=openchamber-agent.service`. The protected MCP installer removes old
admin/engine memberships; the agent joins neither MCP group. Original mode
retains its existing protected MCP arrangement.

The hostd socket is 0600, owned by the front door, with root group and a 0711
runtime directory. The root service consumes systemd's listening descriptor.
It retains the privileges needed for units, namespaces, accounts and ACLs.
Its unit has no `PrivateTmp`, `Protect*` or other option that gives it a mount
namespace of its own: hostd bind-mounts each space's network namespace pins under
`/run/openchamber-hostd/ns`, and the slirp and gatekeeper units systemd starts
must see those mounts. Inside a private mount namespace they stayed plain files,
and slirp failed with "Permission denied" (measured in the harness). The unit
keeps `NoNewPrivileges=yes`, `LockPersonality=yes` and umask 0077. It has no
`User=` line, not even `User=root`: systemd 259 then starts the service with
`LockPersonality` but without `CAP_SETUID`, and creating any host space fails
with "setresuid failed" (measured in the harness).

`setup-agent-docker` checks rootless Docker tools and both subordinate-ID
ranges, enables linger, then invokes the setup tool as the agent. Installation
attempts it once on first separation. Unavailability is reported without failing
the install. Success persists the Docker choice and writes the agent's own
`DOCKER_HOST` socket into its unit. It never joins the host docker group.

`setup-front-docker` does the same for the front door account, whose Docker
runs the Docker place of isolated spaces: a daemon the agent cannot reach, where
the docker group would make the front door root-equivalent. The front door is a
system account, which `useradd` gives no subordinate IDs, so the command first
adds one 65536-wide range after every range `/etc/subuid` and `/etc/subgid`
hold. On success its socket goes into `openchamber.service` as `DOCKER_HOST`.
Without it the Docker place says Docker is unreachable; nothing falls back to
another daemon.

## First separation

`install --separation --dry-run` prints the migration without creating accounts,
changing units, installing packages or writing destinations. A real first
separation stops both system services before copying its data. Migration checks
that `openchamber.service` and `openchamber-agent.service` are inactive, failed
or absent before any destination write. User services
are reported separately and must be stopped by the human before migration.
Source data remains in place for rollback.

Sources are the old env file's absolute `OPENCHAMBER_DATA_DIR`, or the human's
`.config/openchamber`, plus their OpenCode data and configuration. Explicit
agent classes go to the agent. UI authentication, pairing, relay, Spaces,
preferences, voice and notification data stay with the front door. Unknown
entries also stay there and are reported as `unclassified`. The front door's
settings are authoritative; the agent copy uses `pickAgentSettings` from
`agent-server/settings-mirror.js`. Cache, temporary, runtime, log, binary and
lock entries are skipped.

Copies never replace an existing target. Repeating migration preserves existing
files and fills missing directory entries. Before the split the agents ran as the
human and could leave links in this data, and the copy runs as root: an entry
whose target the human does not own is never read, and the manifest records it as
`foreign-skipped`. Each file is read through a handle opened without following a
last link and checked for the human's ownership. OpenCode config symlinks resolve to
private regular copies, including versioned dev-server configuration. OpenCode
worktrees, logs and binaries are excluded from the OpenCode data copy; existing
human worktrees are listed in the report. OpenCode itself installs as the agent
through `runuser`. Each project in the source settings goes through
`createProjectSharing`; a refusal is reported per project and installation
continues. The root-only manifest is saved even after a partial failure.

### Bot state at first separation

Bot control stays in the front door. This includes the top-level `bots` control tree,
provider-event ledger, project `bots.json`, archives and `bot-executions` journals.
Placement records, stage bindings, discovery, pending isolated queues, tool
receipts, provider links and published snapshots keep their existing paths and
exact bytes. Existing host placement remains host placement. Definitions do not
convert already captured executions to isolated runs.

### Retained native Bot main conversations

`migration-main-sessions.ts` preflights local ready main records in
`bots/main-sessions` before ordinary data copies. The exact Bot-key filename,
native root ID, lead time, selection, title and saved directory are retained.
Only the old env's absolute configured Chats root, its default `<oldData>/chats`,
or exact legacy `<oldData>/bots/home/<sha256(botId).slice(0,32)>` can match.
Unknown roots, aliases, local allocating records and malformed captures block
separation without allocating or importing a conversation.

The destination is derived from the installer account input as
`<agent.home>/.config/openchamber/chats/bots/<hash>`. The helper copies exactly
the matched Bot subtree, including legacy home, while retaining all original
source files and the existing owner control copy. Ordinary unrelated chat
directories keep their existing migration policy.

Before an association is published, the stopped OpenCode database and any WAL,
the exact chat tree, and any existing destination contents are fingerprinted
and compared. Missing history or a conflicting/extra destination entry refuses;
an `existing` copy status alone grants no authority. Sources and destinations
must be physical directories and private regular files; source ownership,
hard links, file stability and bounded tree size are checked. The source store,
capture and tree are checked again after copying.

The output is one bounded version-1 record per Bot in the front door's
`bots/main-migrations/<Bot-key>.json`: `{ version, record, directoryDigest,
destination, copy: { database, tree } }`. `record` is the complete original
`{ capture, state: 'ready' }`. The source digest hashes its JSON-encoded
directory; the copy digests bind the verified database/WAL and chat manifests.
There are at most 256 captures and 10,000 entries in each retained tree.
The shared `bot-main-migration.ts` predicate uses Node alone so the unpacked
installer and the bounded runtime service use the same format without loading
runtime dependencies into root bootstrap.

Old `bots/main-migrations` hints are never copied as authority. This namespace
is produced only by the stopped installer after verified copies. The root
manifest records its outcomes; retries accept equal records and never replace
different destinations. Partial copies remain for inspection or safe completion.
A failed association prevents installer completion and runtime mounting.

The association authorizes the private main-adopt owner to relocate that exact
existing native root with supported `session.move`. The agent independently
derives and checks its destination, verifies root/Bot/lead and current project
registration through a safe client context, and requires native and application
archive checks. It refuses a reachable original directory instead of loading
its configuration. ENOENT/EACCES from the exact old address is the supported
relocation condition; no ACL, permission or runtime-privilege expansion is made.
Its pinned `relocating` receipt precedes move. After interrupted acknowledgement,
the exact already-arrived root finishes synchronization without another move,
then the front door atomically converts only its old owner record.

The mounting seam is documented in
[the main owner](../bots/owner-main-sessions.md#integration-boundaries).
The parent must align agent `OPENCHAMBER_CHATS_DIR` with the installer-derived
destination, supply the authoritative application archive reader to agent
execution, and mount the front-door owner after successful migration.
`runtime.ts` and production enablement remain outside this increment.

`migration-main-sessions.test.js` drives the full synthetic installer root
through both placements, explicit Chats configuration, copy conflicts, dry
run, malformed/allocating captures and ignored old hints.
`../bots/owner-main-relocation.test.js` uses the actual association producer
with the authenticated controlled owner/agent fixture, including restart and
single-move recovery. Existing item migration also retains the current optional
`tokens.conversation` field without rewriting older records.

The disposable Linux x64 runtime proof used the installed pinned
2.3.2 server, a fresh copied synthetic store, source-ancestor mode 000 and the
real OpenChamber fetch trust guard. Both original paths returned EACCES;
native move returned 204, preserved original IDs, Bot/lead metadata and message
content, and survived restart/lost acknowledgement. Its owned processes stopped
and the disposable ancestor mode was restored. Native move appends
`location-switched` and `idle` records; retry verifies arrival and skips move
to avoid duplicates. This establishes ordinary inaccessible-source behavior,
not separate-account privilege enforcement or a deployed installer run.

`bot-identities.json`, source-control mutation/audit ledgers and `bot-worktrees`
Git authority remain agent-owned. Executable proof scratch under `bots/proof`
also goes to the agent. Migration copies checkout descriptors and
publication reservations byte for byte. It never copies a live checkout tree,
relocates its path or rewrites an immutable operation descriptor. Existing
directory and Git-directory inode identities remain unchanged.

Each existing checkout requires an offline root-reviewed mapping supplied with
`openchamber-host install --separation --bot-worktrees-file /etc/openchamber/bot-paths.json`.
Use the same flag with `--dry-run` or `scripts/install.sh --host`.
The input is exactly `{ "version": 1, "entries": [mapping] }`. Each mapping is exactly
`{ projectId, itemId, directory, directoryIdentity, gitDirectory, gitIdentity }`.
For example:

```json
{
  "version": 1,
  "entries": [{
    "projectId": "project-id",
    "itemId": "item-id",
    "directory": "/home/alice/.config/openchamber/bot-worktrees/item-id",
    "directoryIdentity": "2050:123456",
    "gitDirectory": "/home/alice/project/.git/worktrees/item-id",
    "gitIdentity": "2050:123457"
  }]
}
```

Root reviews each entry against the captured descriptor and filesystem while the
runtimes are stopped, including removed descriptors. Install the reviewed file
as `root:root 0400` beneath physical root-owned directories with no group or other
write permission. The reader opens every component without following links and
rejects hard links, writable files, changed file identity and extra JSON fields.
It never generates authority from a running agent snapshot. Tests inject only
opened-file identity reads to model root ownership without changing host accounts.
The installer passes the validated entries as `trustedBotWorktrees` to both
migration paths. A dry run with no agent account checks the trees and existing
ACLs without inventing the account's future UID or writing a grant.
Migration matches the captured descriptor and verifies both physical directory
identities. Missing authority, a changed identity, aliases or duplicate ownership
refuse migration. The retained entries are recorded as
`{ version: 1, entries }` in owner `bots/migration-paths.json`, agent
`bot-worktrees/migration-paths.json`, and the root migration manifest's
`botWorktrees`. The owner's copy is the trusted control record; an agent-writable
copy or HTTP request cannot grant new path authority. Execution composition must
consume that explicit legacy mapping while retaining its ordinary exact-item,
project, branch and filesystem checks.

Removed checkout owners also retain their explicit mappings. Their missing
directories are never recreated or granted. Every publication reservation must
match a retained owner's immutable fields, repository, key and publication
branch, including a removed owner. Orphan or conflicting reservations refuse
migration. Unsupported or malformed version-1 descriptor shapes, contradictory
adoption state and malformed inode identities refuse conversion before any ACL
grant or descriptor copy. A historical owner without captured identity fields
cannot acquire a guessed replacement mapping. Original owner and registry bytes
remain unchanged.

### Access to retained Bot checkouts

Ordinary `sharing.share()` rejects `.config` paths and records general project
shares. Migration uses its own root-only grant for explicitly mapped Bot roots;
it adds no project, repository binding or general share record. Normal primary
project sharing still owns access to the repository's common Git objects and refs.
These ACLs do not add Git `safe.directory` exceptions. Foreign-owned retained
checkouts need exact-path trust through the existing Git trust owner, using the
protected migration mapping rather than agent-reported directories.

Only a direct child of the old `bot-worktrees` directory can be a retained
checkout. Its captured Git directory is a second exact tree. `getfacl` and
`setfacl`, from the existing ACL tools package, add agent read/write access to
their regular files and read/write/traverse access to their directories. Default
ACLs inside those trees retain human and agent access to new files. Ancestors
receive only missing traversal permission, preserving any access already held.
HOME, the old data directory and their parents get no new read, list, write or
default access. Existing world-readable files can remain accessible by their
known name after traversal, as with ordinary project sharing.

The complete physical walk is checked before writes. It rejects nonlocal or
nested mounts, hard-linked regular files, set-ID files, changed identities and
unexpected ownership. Symbolic-link entries receive no grant. Every path
component opens without following links; ACL commands address a root-held
`/proc/<pid>/fd/<fd>` handle, so a path replacement cannot redirect a grant.
The commands intentionally follow that trusted descriptor reference. They never
follow an agent-provided filesystem link. A changed ACL refuses the operation
before replacement. Mask changes preserve other principals' effective rights,
including restrictive existing access and default masks.

Dry-run checks the grant without calling `setfacl`. A failed grant prevents
publishing the owner mapping and completing migration. The root journal's
`botWorktreeAccess` records complete or partial grants. Partial ACL changes stay
in place for inspection and an offline retry; no automatic rollback replaces
unrelated permission changes. Granting access never changes checkout ownership,
paths, inode identities, file contents or captured effect descriptors.

Project JSON is split by its existing canonical filename, including hashed stems.
The owner receives the raw `bots` section and Bot scheduled rows. The agent
receives the other keys and ordinary rows. IDs, state, unknown fields and schedule
claim timestamps remain unchanged. This conversion opens only personal storage;
it constructs no project config runtime and reads no shared checkout file.
Bot PR watches move to the owner's `pr-fix-loops.json` even with `pushMode: auto`.
Their private identity/revision, target and history remain intact.

The shared `message-queue.json` is split before either runtime starts. Pending
Bot notices go to owner `bots/host-queues/<sessionId>/message-queue.json`, the path
consumed by `createBotHostSessions`. Ordinary entries stay in the agent's shared
queue. Both copies retain the source revision, original item and message IDs,
text, notice, captured payloads, directory and unknown fields. An existing Bot
enqueue receipt does not remove a pending entry. Source queue and journal bytes
remain unchanged for rollback.

Each notice must match its retained project item, Bot and session. Captured host
placement or matching execution history supplies runtime authority. Conflicting
history, isolated placement or an isolated-stage binding blocks host conversion.
Duplicate IDs, malformed snapshots and destination conflicts block the affected
projects. Unreadable shared state with no identifiable project blocks every
retained item project. All queue destinations are checked before any is created;
a retry accepts only equal records and never replaces a destination. Partial
copies remain for inspection and explicit blocker repair, like project copies.

Malformed snapshots, duplicate IDs and conflicting destinations refuse migration.
Bot control descriptors require byte-identical existing targets. Split project
and fix-loop JSON require equal parsed records. A Bot watch conflicting with
another active PR owner also refuses conversion. No existing destination or
source is replaced. An affected project gets a
`<stem>.json.bots-migration-blocked` marker; the owner-local config adapter refuses
that project until the operator repairs the conflict and removes its marker.
Other complete projects can be copied, but a blocked migration cannot complete
installation or start either runtime. The journal retains the blocked stems and
codes. Repair requires reconciling the source and destination explicitly; a
running agent snapshot is never a bootstrap source for owner control.

### Why live Bot checkouts keep their paths

Captured execution descriptors include checkout paths and inode identities.
Moving directories or substituting copied descriptors would change the authority
of in-flight operations. Explicit verified legacy mappings preserve that authority
while new work uses the separated runtime's ordinary storage.

### Why retained Bot access has a migration-only grant

General project sharing deliberately refuses the human's private application
folders. A root-reviewed immutable checkout mapping identifies the exact
exception; traversal-only ancestor access keeps that exception from opening the
old data directory as a project. Runtime requests cannot create this grant.

### Why pending Bot notices migrate independently of enqueue receipts

The receipt confirms admission to the old shared queue. Owner recovery skips
that already-admitted event, so preserving the pending entry in the owner's
dedicated queue is required for delivery after separation.

### Why migration readers use only Node

The bootstrap runs the unpacked installer before package dependencies exist.
Importing the runtime's Zod-backed validators prevents both install and dry-run
from reaching the reviewed mapping input. Version-1 installer readers preserve
the stored records without importing runtime services. Focused acceptance tests
compare them with runtime readers; the bootstrap test copies the import tree
outside the repository and runs mapping and mixed-queue migration in plain Node
with no installed dependencies.

The migration reader's `Check<T>` predicates infer literal choices, readonly
arrays and required or optional fields without constructing replacement records.
Refinements run after shape checks and retain their narrowed types. Non-strict
contracts retain extra JSON fields; strict contracts expose only their checked
fields. Inputs use the persisted JSON value contract, including absent optional
fields. No type assertion or runtime dependency is needed to retain the original
records, and the standalone bootstrap remains independent of package installation.

If promotion fails, the prior package links, unit files, agent env files, account
mode and update-request ownership are restored before the former server starts.
New accounts and non-destructive migration copies remain for inspection or a
retry. They are never rolled back by deleting human data.

Promotion requires the expected version from both the front door and the agent.
The agent check logs in with its env token, verifies the resulting session, and
checks health through that cookie. A healthy front door alone cannot accept a
broken agent deployment. The live harness remains the check of actual systemd
startup and authenticated server behavior.

Manual `rollback` restores the prior deployment's saved configuration and units
with its package. Crossing back over first separation restores the human unit
and original env/data path; migrated copies and account homes stay intact.
The deployment snapshot never stores env-file contents or the agent token.

## Root commands

Run these as root through `openchamber-host`. `--json` emits a JSON result or
error; `--quiet` suppresses progress and keeps the result. Status needs no root.

- `approve-root-passkey` prints a code for Settings -> Isolated spaces -> Root
  spaces. It waits until expiry or Ctrl-C, then shows the proved label, exact
  origin and fingerprint. Only typing `yes` approves it. A script confirms an
  already waiting candidate with `--confirm <fingerprint>`; it never begins a
  non-interactive approval. Root passkey activation requires separation.
- `root-passkeys` lists approved credentials. `revoke-root-passkey <id>` revokes one.
- `share-project <absolute-path>` and `unshare-project <absolute-path>` apply
  hostd's human-ownership, symlink, filesystem and configuration checks, with
  its explicit partial-result reporting.
- `repair-permissions` recreates missing accounts, resolves names to current
  IDs, repairs front-door, agent, MCP and root hostd ownership, and reapplies
  project shares from authoritative settings. It does not follow restored links
  and leaves a file with more than one hard link to its owner. It rewrites the
  protected MCP service's socket group IDs from the group names, since a restore
  brings back the old host's numbers.
- `backup-prepare --into <new-absolute-directory>` prepares SQLite snapshots and
  a root-only manifest. See [backup and recovery](../../../../../docs/host-backup-and-recovery.md).
- `rotate-agent-token` replaces both root-only env files and restarts both units.
- `setup-agent-docker` retries optional rootless Docker setup and updates its unit.
- `setup-front-docker` does the same for the front door's Docker place.

`uninstall` removes all managed units and the wrapper. Env files and data remain
by default. `--purge` also removes env and protected MCP credentials; the two
account homes require the additional explicit `--purge-accounts`.

## Invariants

1. The owner account cannot change any code root runs or any code OpenChamber
   runs. Every installed file belongs to root with no group or other write
   bit, and the installer refuses a Node.js or npm the owner can replace.
2. The owner can only ask for an update. The request file carries no content;
   the updater reads the repository from `host.json`, which only root writes,
   and installs only a web package whose digest matches the one GitHub
   records. Its dependencies come from the npm registry unpinned, so npm runs
   with `--ignore-scripts` and no dependency runs code as root. node-pty and
   ripgrep ship their Linux x64 and arm64 binaries inside their packages.
3. OpenChamber never runs as root. In separated mode the front door also never
   runs as the human. The three identities must differ.
4. A unit file without the installer's marker line belongs to someone else and
   is never replaced or removed. Settings of the person running the host go
   in drop-ins, which updates keep.
5. Every install goes into a new directory, so the running server's files are
   never replaced under it, also when the same version is installed again.
   `current` moves only after the new version is installed, carries a host
   updater, passes the integrity check and has OpenCode available. When a later
   step throws, or the restarted OpenChamber does not report the new version on
   `/health` within 90 seconds, `current` and `previous` go back to what they
   were, the protected MCP service is reinstalled from the version that ran
   before, that version restarts, and `skipVersion` holds the failed one back.
6. A rollback, automatic or by `main.js rollback`, records the version it left
   in `skipVersion`. The updater does not install that version again; an
   explicit `install` or `update --tarball` clears the hold.
7. The update check of a host install reads the stable channel only, because
   the updater installs the repository's latest release. A Canary pick in
   Settings is not offered there.
8. The protected MCP service is installed before OpenChamber restarts, so the
   new OpenChamber process gets the service's groups. A host the service
   refuses still gets OpenChamber; the result and exit code 2 report it.
9. An update request is consumed before the updater works, so a failing
   update does not run again until the next request or timer. The path unit
   watches with `PathChanged=`, so a request file the owner turned into a
   directory cannot keep restarting the updater.
10. Root never deletes recursively inside the request directory. Uninstall
   first takes it from the owner, then removes the entries it knows.
11. OpenCode is installed by `../opencode/v2-install.js` running as the agent
   through `runuser`, so root never runs a binary the owner can write.
12. The agent token is 32 random bytes in base64url, created once and preserved
    across updates. It appears only in the 2 root-owned 0600 env files, never in
    a unit, argv, result or log. Token rotation is an explicit root operation.
13. Migration preserves human source data and existing destinations. The agent
    receives only the settings mirror allowlist. Project sharing uses hostd's
    checks even when invoked by the installer.

## Decisions

### Why root commands retain the existing trusted record reads

`root-commands.ts` describes root-owned host and protected MCP configuration
without adding schema checks, conversions or field stripping. Reading optional
text followed by `JSON.parse` retains the former reader's ENOENT, empty-file and
malformed-JSON behavior. Account authority still comes from `host.json`; command
arguments cannot substitute account names. Socket group repair retains other
stored fields and resolves the current groups by name. Type-only imports erase,
and runtime imports keep `.js` specifiers for the emitted package.

The command system contract requires complete `HostAccount` records, as project
sharing, account preparation, backup paths and Docker setup already do. The
default `createSystem().account()` currently exposes possibly missing `home` and
`shell` fields from passwd. That adapter mismatch is a strict compilation blocker;
this port neither invents missing account fields nor adds a new refusal policy.

The typed migration entrypoint exports `ownTree`, `requirePhysicalDirectory`
and `shareSettingsProjects` through the same emitted `migrate-accounts.js` path.
The root command keeps those implementations and their ordering, rather than
copying the privileged walk or hiding the import behind a declaration stub.
The repair result names successful project-share results and per-project refusals.
The migration's filesystem system contract stays injectable for fake-system tests.

The focused strict check uses `root-commands.ts` as its only compiler root and
inherits `tsconfig.strict.json`. Its transitive imports also expose existing
`passkey.ts` assertion `userHandle` exact-optional mismatches and protected MCP
service index-signature access errors under `noPropertyAccessFromIndexSignature`.
Those diagnostics must be resolved by their owners before this subset can pass.
The normal fake-system command suite remains
`bun run --cwd packages/web test server/lib/host-install/root-commands.test.js`.
It checks command routing, approval cleanup, backup manifests, permission repair
and Docker setup without running privileged host commands. Its CLI listing cases
exercise the real command in human, quiet and JSON modes on a legacy account
configuration. These fixtures do not prove host privilege enforcement.

### Why the strict subset stops at the system adapter

`host-paths.ts`, `host-files.ts`, `host-inputs.ts`, `host-package.ts`,
`host-units.ts` and `release.ts` have no runtime imports from the remaining
JavaScript orchestration. `host-support.ts`, `accounts.ts` and `managed.ts`
retain their existing exports through these typed owners, so consumers keep
their `.js` specifiers and emitted paths. The OS adapter's protected MCP imports
and migration still need their own typed contracts before the rest can be
checked strictly.

`host-support.ts` exports `HostSystem` from the real adapter and accepts narrow
system contracts for preparation and toolchain selection. The path-integrity
checker and the protected MCP installer supply their typed results directly.
The HTTP adapter returns the release version from a
successful health response; the agent session must authenticate before its
health response can confirm readiness. The account lookup preserves the existing passwd
  split and refuses a malformed passwd entry with missing home or shell fields.
The Linux root check returns false when `process.getuid` is unavailable.

Run the subset checker from the repository root:

```bash
bun ./node_modules/typescript/bin/tsc -p packages/web/server/lib/host-install/tsconfig.strict.json
```

The checker inherits the server's strict options, disallows JavaScript imports
and enables indexed-access and exact-optional checks. JSON reads return the
recursive `JsonValue` contract guaranteed by `JSON.parse`; consumers narrow the
package and release fields before use. Disk paths use the injected root while
systemd text uses live paths.
A retained package with a non-string version is treated like unreadable metadata.
A release asset without a string download URL cannot become a package source.
These readers use Node alone because the unpacked bootstrap has no dependencies.

`main.js` remains a JavaScript filename bootstrap. It must remain an explicit
compiler root and be allowed in `scripts/check-server-types.mjs`'s
`JAVASCRIPT_ENTRIES` when the coordinator integrates the compiler checks.
The typed subset is reached by imports and needs no additional filename roots.

### Why new installs require emitted entrypoints

Published packages contain `build` without the source tree. Accepting source
entrypoints can promote a package that neither systemd nor the CLI can start.
Legacy path selection is limited to existing commands and rollback sources so
an older deployment remains recoverable.

### Why the updater keeps a physical package path

After a rollback to a source-layout release, that release's installer cannot
manage the emitted package retained as `previous`. Keeping the emitted
installer's physical path preserves subsequent rollback and update operations
without retaining another package version. The updater executes only the trusted
Node and sealed package; it does not depend on the command wrapper's directory
permissions.

The server compiler needs explicit roots for `server/lib/host-install/main.js`,
`server/lib/hostd/main.js` and `server/lib/protected-mcp/service/main.js`, alongside
the existing protected MCP relay root. These entrypoints are selected by shell
or systemd paths; ordinary imports do not reach them. `v2-install.ts` is already
reachable from the OpenCode runtime imports.

`bootstrap-layout.test.js` downloads synthetic archives through a local command
fixture and checks their real digests before running the emitted installers.
`emitted-layout.test.js` launches generated unit commands against a source-free
synthetic runtime and covers update, rollback and failed-health recovery across
layouts. These checks do not start host services or prove an actual release
archive contains the compiler output; release integration owns that build check.

### Why a root updater and not a root OpenChamber server

The HTTP server, its routes, extensions and the agent it starts would all run
as root, and any defect in one of them would be root on the host. The updater
is a short oneshot. Hostd separately owns the root operations needed by Spaces;
the web server reaches it through the front door's private Unix socket.

### Why a dedicated front-door account and not the human account

The front door holds UI authentication, pairing, MCP administration and hostd
access. A dedicated private home keeps those files outside the human and
agent accounts, including the agent's user manager and rootless Docker.

### Why copy and not move

The source is the person's rollback copy. Exclusive destination creation lets
a partial migration be resumed without replacing already migrated data.

### Why ownership is repaired by name and not stored IDs

Restoring on another host can assign the same name a different ID. Repair
resolves each service account locally so a backup's numbers cannot grant
front-door or root state to an unrelated account.

### Why a request file and not a socket or sudo rule

A path unit is enough to start a oneshot, needs no listener and no password,
and the empty file gives the owner nothing to choose. A sudo rule would also
be blocked by `NoNewPrivileges=yes` on OpenChamber's own unit.

### Why GitHub's recorded asset digest and not a signature

GitHub records a SHA-256 digest for every release asset, and both the bootstrap
script and the updater check it. This trusts whoever can publish releases in
the configured repository. A signature with a key pinned at install time would
also survive a compromised GitHub account; it is not built yet.

### Why npm installs the package under root

The web package needs its dependencies and node-pty's native build. Running
npm from a root-owned Node.js into a staging directory, with an empty user
config and a root-only cache, keeps the result root-owned and leaves the
owner's npm configuration out of it.

### Why npm skips install scripts and not a lockfile

A lockfile in the release would pin every dependency, but the web package does
not ship one, and adding it changes the release pipeline. Skipping install
scripts keeps unverified dependency code from running as root today; the
dependencies are still resolved at install time, so two installs of one
version can differ. A shrinkwrap in the release would close that.

### Why releases without a host updater are refused

A release published before this module would replace `current` with code
that has no `main.js`. The updater unit would then fail on every run and the
host could not update again without a person.
