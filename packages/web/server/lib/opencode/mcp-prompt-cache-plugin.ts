const PLUGIN_ID = 'openchamber-mcp-prompt-cache';

const PLUGIN_SOURCE = String.raw`
// OpenCode 2.4.0 drops notice IDs and source metadata before these hooks.
// Check every paragraph, since a native update can include other sources.
const openings = new Set([
  "The Code Mode tool catalog has changed.",
  "The Code Mode tool catalog has changed. This catalog supersedes the previous Code Mode tool catalog.",
  "# Code Mode",
  "No Code Mode tools are currently available. Later Code Mode catalog updates may add or remove tools. Do not call \x60execute\x60 unless there is at least one available Code Mode tool.",
  "The \x60execute\x60 tool is no longer available. Permitted tools are now available as direct tool calls.",
  "<mcp_instructions>",
  "The available MCP server instructions have changed. This list supersedes the previous one.",
  "New MCP server instructions are available in addition to those previously listed:",
  "The following MCP server instructions have changed. Each entry replaces the previously listed server with the same name:",
  "MCP server instructions are no longer available.",
])
const mcpOpening = (line) => openings.has(line) || /^Instructions for the following MCP servers are no longer available: .+\.$/.test(line)
const catalogDetail = /^(?:New tools are available(?: in addition to those previously listed)?:|Changed tool listings supersede the previously listed ones:|The following (?:tools are no longer available and must not be called|tool namespaces are no longer available and must not be used): |You can also look up tools that aren't listed with the global |The tools listed below(?:, and \x60search\x60,)? cannot be called directly:|The catalog is (?:complete\.|partial\.)|## Code Mode tools \(call only inside \x60execute\x60\)|- search\(|- [A-Za-z0-9_-]+ \(\d+ tools?(?:, (?:none|\d+) shown)?\))/

const holdsNativeUpdates = (model) => {
  // The merged model entry includes any adapter override under the Anthropic provider.
  if (!/^@opencode(?:-ai)?\/ai\/providers\/anthropic(?:-compatible)?$/.test(model.package)) return false
  const version = /(?:^|[./])claude-([a-z]+)-(\d+)(?:[.-](\d{1,2}))?(?:$|[-:@])/i.exec(model.modelID)
  return version !== null && (Number(version[2]) >= 5 || (
    version[1].toLowerCase() === "opus" && Number(version[2]) === 4 && Number(version[3]) >= 8
  ))
}

const isMcpUpdate = (message, text) => {
  const metadata = message.metadata
  if (metadata?.notice !== undefined || metadata?.instructionSources !== undefined) {
    return metadata.notice === "instructions"
      && Array.isArray(metadata.instructionSources)
      && metadata.instructionSources.length > 0
      && metadata.instructionSources.every((source) => source === "core/codemode" || source === "core/mcp-guidance")
  }
  return text.split("\n\n").every((section, index) => {
    const firstLine = section.split("\n", 1)[0]
    return mcpOpening(firstLine) || (index > 0 && catalogDetail.test(firstLine))
  })
}

const projectNotices = (ctx) => async (draft) => {
  const pending = new Set()
  let nativeUpdateQueued = false
  let checkedModel = false
  for (let index = 0; index < draft.messages.length; index++) {
    const message = draft.messages[index]
    switch (message.role) {
      case "assistant":
        for (const part of message.content) {
          if (part.type === "tool-call" && part.providerExecuted !== true) pending.add(part.id)
          // Anthropic releases its native updates before a replayable assistant.
          if (part.type === "tool-call" || part.type === "compaction" || (part.type === "text" && part.text.trim())) {
            nativeUpdateQueued = false
          }
          if (nativeUpdateQueued && part.type === "reasoning") {
            const signature = part.encrypted ?? part.providerMetadata?.anthropic?.signature
            if (signature?.trim() || (signature === undefined && typeof part.providerMetadata?.anthropic?.redactedData === "string")) {
              nativeUpdateQueued = false
            }
          }
        }
        break
      case "tool":
        for (const part of message.content) {
          if (part.type === "tool-result") pending.delete(part.id)
        }
        break
      case "system": {
        if (message.content.length === 1 && message.content[0].type === "effort") break
        // Keep relative order when the adapter is holding an earlier native
        // update, and keep its validation of tool-call/result pairing.
        if (nativeUpdateQueued) break
        if (pending.size > 0 || message.tools !== undefined || !message.content.every((part) => part.type === "text")) {
          nativeUpdateQueued = true
          break
        }
        const text = message.content.map((part) => part.text).join("\n")
        if (!isMcpUpdate(message, text)) {
          nativeUpdateQueued = true
          break
        }
        if (!checkedModel) {
          const model = await ctx.model.list().then(
            ({ data }) => data.find(({ providerID, id }) => providerID === draft.model.providerID && id === draft.model.id),
            () => undefined,
          )
          if (!model || !holdsNativeUpdates(model)) return
          checkedModel = true
        }
        const escaped = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
        draft.messages[index] = {
          ...message,
          role: "user",
          content: [{ type: "text", text: "<system-update>\n" + escaped + "\n</system-update>", cache: message.content.at(-1)?.cache }],
        }
        break
      }
      case "user":
        break
    }
  }
}

export default {
  id: ${JSON.stringify(PLUGIN_ID)},
  setup: async (ctx) => {
    const project = projectNotices(ctx)
    for (const name of ["context", "generate", "compaction"]) {
      await ctx.session.hook(name, project, { providerID: "anthropic" })
    }
  },
}
`;

const PLUGIN_PACKAGE_JSON = `${JSON.stringify({
  name: PLUGIN_ID,
  version: '0.0.0',
  private: true,
  type: 'module',
  exports: { '.': './index.js' },
}, null, 2)}\n`;

export const materializeMcpPromptCachePlugin = async ({ fsPromises, path, instanceDir }: {
  readonly fsPromises: Pick<typeof import('node:fs/promises'), 'mkdir' | 'writeFile'>;
  readonly path: Pick<typeof import('node:path'), 'join'>;
  readonly instanceDir: string;
}) => {
  const directory = path.join(instanceDir, 'mcp-prompt-cache', PLUGIN_ID);
  await fsPromises.mkdir(directory, { recursive: true });
  await fsPromises.writeFile(path.join(directory, 'package.json'), PLUGIN_PACKAGE_JSON, { mode: 0o600 });
  await fsPromises.writeFile(path.join(directory, 'index.js'), PLUGIN_SOURCE, { mode: 0o600 });
  return directory;
};
