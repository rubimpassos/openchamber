import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { vi } from 'vitest';
import { createAgentToolRuntime } from '../agent-tool/runtime.js';
import { cleanups, serve } from '../agent-server/bot-service-main.test-support.js';

/** Real generated plugin, authenticated callback and child dispatch over controlled HTTP. */
export async function managedCheckpointTools(f) {
  let port;
  const runtime = createAgentToolRuntime({
    crypto, fsPromises: fs, path, instanceDir: path.join(f.dataDir, 'managed-checkpoint'),
    getActivePort: () => port,
    executeBotAction: (request, options) => f.child.handleTool(request, options),
  });
  const app = express();
  runtime.registerRoutes(app, express);
  const peer = await serve(app);
  port = Number(new URL(peer.origin).port);
  const plugin = await runtime.materializePlugin({
    includeBot: true, includeControl: false, includeWeb: false, includeMemory: false,
  });
  const env = runtime.createChildEnv();
  vi.stubEnv('OPENCHAMBER_AGENT_TOOL_URL', env.OPENCHAMBER_AGENT_TOOL_URL);
  vi.stubEnv('OPENCHAMBER_AGENT_TOOL_TOKEN', env.OPENCHAMBER_AGENT_TOOL_TOKEN);
  const agents = [{ id: 'build', permissions: [{ action: '*', resource: '*', effect: 'allow' }] }];
  const tools = [];
  const { default: generated } = await import(pathToFileURL(path.join(plugin, 'index.js')).href);
  const cleanup = await generated.setup({
    location: { directory: f.binding?.directory ?? f.space?.directory ?? f.project.path },
    agent: { transform: (edit) => edit({
      list: () => agents, update: (id, update) => update(agents.find((agent) => agent.id === id)),
    }) },
    tool: { list: async () => [], transform: (edit) => edit({
      list: () => [], add: (tool) => tools.push(tool), remove: () => {}, namespace: () => {},
    }) },
  });
  cleanups.push(() => cleanup?.());
  const visible = (permissions) => tools.filter((tool) => {
    const action = tool.options.permission ?? tool.name;
    const rule = [...agents[0].permissions, ...permissions].findLast((entry) =>
      entry.action === action || entry.action === '*');
    return rule?.effect !== 'deny';
  }).map((tool) => tool.name);
  const call = async (input, identity = { sessionID: f.root.sessionId, id: 'checkpoint_regression' }) => {
    const tool = tools.find((entry) => entry.name === 'openchamber_checkpoint');
    if (!tool) throw new Error('The managed checkpoint tool was not registered');
    const result = await tool.execute(input, { ...identity, progress: async () => {} });
    return JSON.parse(result.content);
  };
  return { tools, visible, call, runtime };
}
