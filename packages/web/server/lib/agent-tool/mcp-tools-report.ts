export const MCP_TOOLS_REPORT = `
    const endpoint = process.env.OPENCHAMBER_AGENT_TOOL_URL
    const token = process.env.OPENCHAMBER_AGENT_TOOL_TOKEN
    let previous = null
    let pending = false
    const report = async () => {
      if (pending || controller.signal.aborted) return
      pending = true
      try {
        const tools = (await ctx.tool.list())
          .filter((tool) => tool.options?.namespace)
          .map((tool) => ({ namespace: tool.options.namespace.replace(/[^A-Za-z0-9_-]/g, "_"), name: tool.name, description: tool.description, repeatable: tool.options.codemode?.idempotent === true }))
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
        const snapshot = JSON.stringify(tools)
        if (snapshot === previous || controller.signal.aborted) return
        const response = await fetch(endpoint + "/mcp-tools", {
          method: "POST",
          headers: { authorization: "Bearer " + token, "content-type": "application/json" },
          body: JSON.stringify({ directory: ctx.location.directory, tools }),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
        })
        if (response.ok) previous = snapshot
        await response.body?.cancel()
      } catch {
        // A failed read/report preserves the last acknowledged catalog and retries next tick.
      } finally { pending = false }
    }
    if (!endpoint || !token) return () => controller.abort()
    void report()
    const timer = setInterval(report, 30_000)
    timer.unref?.()
    let changed
    const followMcpTools = async (events) => {
      for await (const _event of events) {
        clearTimeout(changed)
        if (controller.signal.aborted) return
        changed = setTimeout(report, 500)
        changed.unref?.()
      }
    }
    if (ctx.event?.subscribe) {
      followMcpTools(ctx.event.subscribe({ types: ["mcp.status.changed"] }))
        .catch((error) => console.warn("[openchamber-agent-tool] stopped following MCP tool changes:", error?.message ?? error))
    }
    return () => { clearInterval(timer); clearTimeout(changed); controller.abort() }`;
