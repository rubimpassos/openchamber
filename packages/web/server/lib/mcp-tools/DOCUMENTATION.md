# MCP tools

## Ownership

This module owns the in-memory tool reports for the managed OpenCode child,
`GET /api/projects/:projectId/mcp-tools` for bots, and `GET` and `PUT
/api/config/mcp/:name/tools` for the Tools tab in Settings. The agent-tool
runtime owns callback authentication and plugin generation. The project registry
resolves project IDs; the OpenCode lifecycle supplies the current client and
external-process mode. `../opencode/mcp-tool-permissions.ts` reads and writes the
permission rules. All of it runs beside OpenCode, in the agent service of a
separated installation.

## Invariants

- Reports contain `{ directory, tools: [{ namespace, name, description,
  repeatable }] }`. `repeatable` is OpenCode's `codemode.idempotent`.
  Parsing produces trusted objects before replacing a complete directory catalog.
  Invalid reports leave the previous catalog intact.
- A report has at most 10,000 tools and 1 MB of parsed JSON. Names and namespaces
  have at most 256 characters, descriptions 16,384, directories 4,096. At most
  256 directory catalogs are retained. Capacity failures reject the new location;
  existing catalogs remain valid. Child rotation clears all reports.
- Namespace normalization replaces every character outside `[A-Za-z0-9_-]`
  with `_`, matching OpenCode. Tool names retain their MCP spelling.
- Each request resolves the project's current directory and calls the SDK once
  as `client.mcp.list({ location: { directory } })`. It never starts other
  project locations. A mismatched response location is a failure.
- SDK server names and current statuses are authoritative. Reports supply only
  matching tools. Disconnected servers remain visible with their current status.
- Responses are `{ status, servers: [{ name, status, tools }] }`, where server
  status is the SDK's nested `status.status` string. An absent managed report is
  `loading`; a successful empty report is `ready`. External OpenCode is always
  `external` and has no reported tools, allowing the editor to accept manual names.
- SDK failures and malformed responses produce HTTP errors and preserve reports.
  Responses never include provider error messages or callback credentials.

## One server's tools and permissions

`GET /api/config/mcp/:name/tools?directory=` answers `{ status, server, tools:
[{ name, description, readOnly, effect }] }`. `server` is the live SDK status, or
null for a server OpenCode does not run there. `effect` is what the agent may do
in that directory: the last matching rule with resource `*` for the action
`<server>_<tool>`, across the user's and the custom config, every config file
OpenCode reads around the project, and the choices made in Settings for that
project. With `scope=global`, `directory` only
says where to list the tools, and `effect` is the choice for every project.

`PUT` takes `{ effects: { <tool>: "allow" | "ask" | "deny" } }`. It adds a rule
only where the remaining ones give another effect.

| Request | Where the choice is stored |
| --- | --- |
| `directory` | `permissions` of the project's file in `<data-dir>/mcp-project-local`, beside its Local project servers |
| `scope=global`, or no directory | `permissions` of the user's OpenCode config. A tool that already has a rule in the user's `opencode.jsonc` changes there, because OpenCode reads that file last |

The answer is a fresh read. A rule in the repository's own config still wins over
a choice for the project and shows its effect, and the page says so. A tool set to
`ask` also loses its saved "Always allow" answers in the same reach, which would
otherwise keep answering for it. That happens first: a choice is saved only once
nothing answers in its place. OpenCode applies both without a restart.

## Decisions

### Why read-only is partly a guess

An MCP server can mark a tool `readOnlyHint` or `idempotentHint`. OpenCode keeps
only one flag for both, `codemode.idempotent`, so an idempotent update looks the
same as a read. `isReadOnlyTool` takes that flag and then trusts the first known
verb in the tool's name. A tool without the flag counts as changing data. The
groups only sort the page; no permission depends on them.

### Why a project's choices reach OpenCode through a marker rule

A choice for one project must not land in the repository, where everyone who
clones it would get it, and OpenCode 2.2 has no private config layer per project.
So the project-local MCP plugin, which already watches the project's private file,
adds the rules to every agent.

OpenCode concatenates the config layers into one list per agent and the last match
wins, so appending the rules would put them above the repository's own config and
above an agent's own `permissions`. The managed config file therefore ends its
rules with `openchamber_project_permissions`, an action no tool has. The plugin
inserts the project's rules right after it: above the user's config, below the
repository's and the agent's.

OpenCode applies agent transforms in registration order and registers its own
config after every plugin, so a transform made during plugin setup runs before
the marker exists. The plugin registers its transform once OpenCode's list shows
the marker without the rules, and again on `agent.updated` whenever a config
reload has moved the marker behind it.

When the user sets `OPENCODE_CONFIG`, the marker goes into
`OPENCODE_CONFIG_CONTENT`, which OpenCode reads after the project, and the
project's choices then win over the repository too. `rulesAround` in
`../opencode/mcp-tool-permissions.ts` computes the shown effect in the same order.

### Why tool reports accompany SDK server reads

The official SDK lists server names and connection status but has no MCP tool
catalog route. The managed plugin's tool registry supplies descriptions while
the SDK remains authoritative for the servers currently configured in the project.

### When the plugin reports

The plugin reports half a second after OpenCode's `mcp.status.changed` event, so
a server's tools reach Settings about a second after it connects. A 30-second
tick covers a missed event and a connected server that changes its tools:
OpenCode does not pass `mcp.tools.changed` on to plugins.

### Why failed reports retry on the next interval

The plugin records a snapshot only after a successful callback. The next 30-second
tick retries an unacknowledged snapshot; an additional retry loop would duplicate
the existing schedule. One report may be in flight per plugin location.

## Coordinator integration

1. Construct `createMcpToolsRuntime({ resolveProjectDirectory, createClient,
   isExternalOpenCode })` once per server instance. The resolver returns the
   registered project's absolute path or null. `createClient(directory)` returns
   the current official SDK promise client. `isExternalOpenCode()` reads the
   current lifecycle mode. None of these callbacks may fan out across projects.
2. Pass that instance as `mcpToolsRuntime` to `createAgentToolRuntime`. Its existing
   `registerRoutes(app, express)` adds the authenticated report callback at
   `/api/openchamber/agent-tool/mcp-tools`. `createChildEnv()` clears old reports
   when rotating the per-child token.
3. Call `registerMcpToolRoutes(app, { mcpToolsRuntime, dataDir,
   resolveOptionalProjectDirectory })` after normal UI authentication and before
   the generic OpenCode proxy. The routes rely on that existing UI authentication. The report callback separately enforces
   same-machine and per-child-token authentication.
4. If the lifecycle changes OpenCode ownership without calling `createChildEnv`,
   call `mcpToolsRuntime.clear()` at that boundary before accepting managed reports.
   External reads ignore all managed reports even before clearing.

## Runtimes

| Runtime | Behavior |
| --- | --- |
| Web | Managed catalog through the server; external mode permits manual names. |
| Electron | Uses the same in-process server and managed plugin. |
| Hosted mobile | Reads the connected server's project catalog. |
| Capacitor mobile | Reads the connected server's project catalog. |
| VS Code | Bots and their lens editor are unsupported. The webview answers `/api/config/mcp/:name/tools` with 501, which hides the Tools tab. |
