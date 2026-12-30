import { z } from 'zod';
import type { Application, Request, Response } from '../shared/http-contracts.js';
import { createMcpToolPermissions } from '../opencode/mcp-tool-permissions.js';
import { normalizeMcpNamespace, type createMcpToolsRuntime } from './runtime.js';

type McpToolRouteDependencies = {
  readonly mcpToolsRuntime: ReturnType<typeof createMcpToolsRuntime>;
  readonly dataDir: string;
  readonly resolveOptionalProjectDirectory: (req: Request) => Promise<{ readonly directory?: string | null; readonly error?: string | null }>;
};

const hasStatusCode = (error: unknown): error is Error & { readonly statusCode: number } =>
  error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number';

const effectsSchema = z.object({
  effects: z.record(z.string().min(1).max(256), z.enum(['allow', 'ask', 'deny'])).refine((effects) => Object.keys(effects).length <= 10_000),
});

export const registerMcpToolRoutes = (app: Application, { mcpToolsRuntime, dataDir, resolveOptionalProjectDirectory }: McpToolRouteDependencies) => {
  const permissions = createMcpToolPermissions({ dataDir });
  app.get('/api/projects/:projectId/mcp-tools', async (req, res) => {
    try {
      return res.json(await mcpToolsRuntime.getProjectTools(req.params.projectId ?? ''));
    } catch (error) {
      const statusCode = hasStatusCode(error) ? error.statusCode : 502;
      return res.status(statusCode).json({ error: 'Unable to read project MCP tools' });
    }
  });

  const actionOf = (server: string, tool: string) => normalizeMcpNamespace(`${server}_${tool}`);

  const scopeOf = (req: Request, directory: string | null) => req.query.scope === 'global' ? null : directory;

  const sendServerTools = async (res: Response, name: string, directory: string | null, scope: string | null) => {
    const { tools, ...catalog } = await mcpToolsRuntime.getServerTools(name, directory);
    const effects = permissions.read(tools.map((tool) => actionOf(name, tool.name)), scope);
    return res.json({ ...catalog, tools: tools.map((tool) => ({ ...tool, effect: effects.get(actionOf(name, tool.name)) })) });
  };

  app.get<unknown, { name: string }>('/api/config/mcp/:name/tools', async (req, res) => {
    const { directory = null, error } = await resolveOptionalProjectDirectory(req);
    if (error) return res.status(400).json({ error });
    try {
      return await sendServerTools(res, req.params.name, directory, scopeOf(req, directory));
    } catch (cause) {
      return res.status(hasStatusCode(cause) ? cause.statusCode : 502).json({ error: 'Unable to read MCP tools' });
    }
  });

  app.put<unknown, { name: string }>('/api/config/mcp/:name/tools', async (req, res) => {
    const body = effectsSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: 'effects must map tool names to allow, ask or deny' });
    const { directory = null, error } = await resolveOptionalProjectDirectory(req);
    if (error) return res.status(400).json({ error });
    const { name } = req.params;
    const scope = scopeOf(req, directory);
    const effects = new Map(Object.entries(body.data.effects).map(([tool, effect]) => [actionOf(name, tool), effect]));
    try {
      await mcpToolsRuntime.forgetApprovals(new Set([...effects].filter(([, effect]) => effect === 'ask').map(([action]) => action)), scope);
      await permissions.write(effects, scope);
      return await sendServerTools(res, name, directory, scope);
    } catch (cause) {
      console.error('Failed to save MCP tool permissions:', cause);
      return res.status(500).json({ error: 'Failed to save MCP tool permissions' });
    }
  });
};
