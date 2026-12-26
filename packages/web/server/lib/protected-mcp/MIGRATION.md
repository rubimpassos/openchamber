# Migrating existing MCP servers into the protected service

Use a version 1 JSON manifest to move connection definitions, file-backed
credentials and worker state into the protected MCP service. Install the service
first. See [the protected service documentation](DOCUMENTATION.md#topology-on-the-host)
and [host installation](../host-install/DOCUMENTATION.md) for account separation.
Keep the existing MCP configuration and credential sources until the new
connections work. For migrations that replace an authorization or tool policy,
check the new permissions before enabling the connections for agents.

## Write the manifest

Create the manifest in a directory that only the administrator can write.
Review every destination, executable, argument, environment variable and path
before running the migration as root. Put only connection settings, file paths
and slot names in the manifest. Keep secret values in the source files.

```json
{
  "version": 1,
  "connections": [
    {
      "id": "pmcp_0000000000000001",
      "source": "legacy:example/issues",
      "definition": {
        "name": "example-issues",
        "transport": "http",
        "http": {
          "url": "https://mcp.example.com/issues",
          "headers": { "Authorization": { "secret": "token", "prefix": "Bearer " } }
        },
        "policy": {
          "allowTools": ["list_issues", "get_issue"],
          "argumentPolicy": [{ "tool": "get_issue", "argument": "project", "allow": ["example"] }]
        },
        "instructions": "Use the example project."
      },
      "credentials": { "token": { "envFile": "/root/mcp-import/issues.env", "key": "ISSUES_TOKEN" } },
      "expectedTools": ["list_issues", "get_issue"]
    },
    {
      "id": "pmcp_0000000000000002",
      "source": "legacy:example/reports",
      "definition": {
        "name": "example-reports",
        "transport": "stdio",
        "stdio": {
          "command": "/usr/local/bin/report-mcp",
          "args": ["--config", { "state": "config/settings.json" }],
          "env": {
            "REPORTS_API_KEY": { "secret": "api_key" },
            "REPORTS_CREDENTIALS": { "secretFile": "credentials" }
          }
        }
      },
      "credentials": {
        "api_key": { "file": "/root/mcp-import/reports.json", "json": ["reports", "apiKey"] },
        "credentials": { "file": "/root/mcp-import/credentials.json" }
      },
      "stateFiles": [{ "from": "/root/mcp-import/settings.json", "to": "config/settings.json" }]
    }
  ],
  "selections": [
    { "scope": "global", "name": "issues", "connection": "pmcp_0000000000000001" },
    { "scope": "project", "project": "/srv/projects/example", "name": "reports", "connection": "pmcp_0000000000000002" }
  ]
}
```

Each connection needs a unique `id` in the form `pmcp_` plus 16 lowercase hex
characters, a short `source` label such as `legacy:example/issues`, and a
`definition` with a unique `name`. Keep the IDs stable across retries. A
`definition` uses the same grammar as the connections API. It accepts HTTP or
stdio transport settings, `enabled`, `policy` and `instructions`. Credentials
belong in slots referenced by `secret` or `secretFile`, never in arguments or
ordinary environment values.

Supply exactly one credential source per referenced slot. Each source must
resolve to a nonempty string:

- `{ "envFile": "/absolute/path.env", "key": "TOKEN" }` reads the first
  matching `KEY=value` line. Double-quoted values use JSON escaping and single
  quotes are removed. The parser does not execute shell syntax.
- `{ "file": "/absolute/credentials.json" }` reads text and removes one final
  newline, if present. Use this for a whole credential file.
- `{ "file": "/absolute/config.json", "json": ["account", "token"] }`
  reads a nested string in a JSON object. Use 1 to 8 nonempty object keys. This
  is a key path, not JSONPath, and does not index arrays.

Optional `stateFiles` copy files from absolute `from` paths to relative `to`
paths under the connection directory. Use matching `{ "state": "relative/path" }`
references for worker arguments or environment variables. Use credential sources
for secrets. Optional `expectedTools` records the tool names to compare after
starting the service; the migration does not launch upstream servers.

Use optional `selections` to record the alias `name`, connection ID and
`scope` for each mapping. Project selections include the absolute `project`
directory; `disabled: true` can mask an inherited global selection. The CLI
reports selections for the administrator to apply after migration.

### Connections that require sign-in

OAuth access and refresh tokens and AWS IAM Identity Center sessions are not
imported. Configure the provider and sign in through **Settings > MCP** after
starting the service. A registered OAuth client secret can use any credential
source above. `http.oauth` configures HTTP sign-in. `stdio.oauth` requires an
issuer and at least one OAuth delivery environment entry. See
[stdio OAuth delivery](DOCUMENTATION.md#stdio-oauth-delivery) for the worker formats.

To use IAM Identity Center, put `awsSso` under `definition.stdio` instead of
`oauth`. For example:

```json
{
  "startUrl": "https://example.awsapps.com/start",
  "region": "us-east-1",
  "profiles": [{ "name": "reports", "accountId": "123456789012", "roleName": "ReadOnly" }],
  "defaultProfile": "reports"
}
```

## Preview, apply and select

Use the Node executable approved for the installed service. Adjust `--state`
if the host uses a different directory. Stop the service before running the
migration to keep definitions, credentials and state files consistent.

```bash
sudo systemctl stop openchamber-protected-mcp.service
sudo node /usr/lib/openchamber-protected-mcp/current/lib/protected-mcp/service/migrate.js \
  apply --state /var/lib/openchamber-protected-mcp --manifest /root/mcp-manifest.json --dry-run
sudo node /usr/lib/openchamber-protected-mcp/current/lib/protected-mcp/service/migrate.js \
  apply --state /var/lib/openchamber-protected-mcp --manifest /root/mcp-manifest.json
sudo systemctl start openchamber-protected-mcp.service
```

The dry run reads definitions and source files without changing service state.
Review the report before applying. It prints slot names and short fingerprints,
not credential values. Keep reports private. Apply does not overwrite an existing
connection with a different destination, tool policy or instructions. If apply
stops midway, fix the reported error and rerun the same manifest to resume.

Sign in where required. Apply the reported selections in **Settings > MCP**,
or with `PUT /api/protected-mcp/selections/:name` using the intended directory
for project scope. The request body is `{ "scope": "project", "connection":
"pmcp_0000000000000002" }` for a project mapping such as `reports`. OpenChamber
refuses an alias already in use by an ordinary MCP entry. If reusing a name,
back up and remove or rename that ordinary entry before creating the selection.
Reconnect the new alias, compare its tools with `expectedTools`, and exercise
both a permitted call and any restrictions before removing the old configuration.

## Roll back

Remove the selections you applied through Settings or the selections API. The
migration journal tracks connections created by the CLI, not the selections or
changes to ordinary MCP configuration. To remove journaled connections, stop
the service and run:

```bash
sudo systemctl stop openchamber-protected-mcp.service
sudo node /usr/lib/openchamber-protected-mcp/current/lib/protected-mcp/service/migrate.js \
  rollback --state /var/lib/openchamber-protected-mcp
sudo systemctl start openchamber-protected-mcp.service
```

Rollback removes all connections tracked by this state's migration journal,
including their imported credentials and state. It leaves pre-existing
connections alone. Restore the ordinary MCP configuration from your backup and
reconnect it. If a selection still points at a removed connection, clean it up
in Settings. Rollback does not sign out of providers or change source files.
