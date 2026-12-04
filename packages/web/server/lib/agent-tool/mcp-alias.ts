export const mcpToolAliasName = (toolId: string) => `openchamber_mcp_${toolId}`;

export const MCP_ALIAS_SETUP = String.raw`
    const aliasPrefix = mcpToolAliasName("")
    const aliasAction = mcpToolAliasName("*")
    const normalizeAction = (action) => process.platform === "win32" ? action.toLowerCase() : action
    const isAliasDeny = (rule) => rule && normalizeAction(rule.action) === aliasAction && rule.resource === "*" && rule.effect === "deny"
    const matchesAliasAction = (action, pattern) => {
      let escaped = pattern.replace(/[.+^{}()|$[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")
      if (escaped.endsWith(" .*")) escaped = escaped.slice(0, -3) + "( .*)?"
      return new RegExp("^" + escaped + "$", process.platform === "win32" ? "i" : "").test(action)
    }
    const mayMatchAlias = (action) => {
      const pattern = action.endsWith(" *") ? action.slice(0, -2) : action
      // Aliases contain only tool-name characters. Before the first star,
      // the pattern must agree with the reserved prefix at every position.
      if (/[^A-Za-z0-9_?*-]/.test(pattern)) return false
      const head = pattern.split("*", 1)[0]
      if (head.length === pattern.length && head.length < aliasPrefix.length) return false
      return matchesAliasAction(aliasPrefix.slice(0, head.length), head.slice(0, aliasPrefix.length))
    }
    const hasAliasDeny = ({ permissions }) => {
      let covered = false
      for (let index = permissions.length - 1; index >= 0; index--) {
        const rule = permissions[index]
        if (isAliasDeny(rule)) return true
        if (covered) continue
        if (rule.resource === "*" && rule.effect === "deny") {
          // A trailing star can extend a prefix match to cover all alias names.
          covered = rule.action.endsWith("*") && !rule.action.endsWith(" *") && matchesAliasAction(aliasPrefix, rule.action)
        } else if (mayMatchAlias(rule.action)) {
          return false
        }
      }
      return false
    }
    const denyAliases = (agents) => {
      for (const { id } of agents.list()) {
        agents.update(id, (agent) => {
          agent.permissions = agent.permissions.filter((rule) => !isAliasDeny(rule))
          agent.permissions.push({ action: aliasAction, resource: "*", effect: "deny" })
        })
      }
    }
    let aliasDeny = await ctx.agent.transform(denyAliases)
    let reconciliation = Promise.resolve()
    const reconcileAliases = () => {
      reconciliation = reconciliation.then(async () => {
        while (!controller.signal.aborted) {
          const agents = (await ctx.agent.list()).data
          if (controller.signal.aborted || agents.every(hasAliasDeny)) return
          const previous = aliasDeny
          aliasDeny = await ctx.agent.transform(denyAliases)
          await previous.dispose()
          // Re-read: another plugin can change the registry while replacement awaits.
        }
      }).catch(() => {
        if (!controller.signal.aborted) console.warn("[openchamber-agent-tool] could not refresh MCP alias defaults")
      })
      return reconciliation
    }
    const followAliasAgents = async () => {
      for await (const _event of ctx.event.subscribe({ types: ["agent.updated"], signal: controller.signal })) {
        await reconcileAliases()
      }
    }
    void followAliasAgents().catch(() => {
      if (!controller.signal.aborted) console.warn("[openchamber-agent-tool] stopped maintaining MCP alias defaults")
    })
    void reconcileAliases()
    const gateAliasVisibility = async (request) => {
      const aliases = Object.keys(request.tools).filter((name) => normalizeAction(name).startsWith(aliasPrefix))
      if (aliases.length === 0) return
      // This request boundary fails closed if the session cannot be read.
      const rules = await ctx.session.get({ sessionID: request.sessionID })
        .then((session) => session.permissions ?? [], () => [])
      for (const name of aliases) {
        const rule = rules.findLast((rule) => matchesAliasAction(name, rule.action) && matchesAliasAction("*", rule.resource))
        if (rule?.effect !== "allow" && rule?.effect !== "ask") delete request.tools[name]
      }
    }
    for (const hook of ["context", "generate", "compaction"]) {
      await ctx.session.hook(hook, gateAliasVisibility)
    }
`;
