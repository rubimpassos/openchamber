import path from 'node:path';
import { z } from 'zod';
import type { SessionClient } from '../openchamber-sessions/opencode-client-contract.js';

const directorySchema = z.string().min(1).max(4096).refine(path.isAbsolute).transform((value) => path.normalize(value));
const identifier = z.string().min(1).max(256);
const toolSchema = z.object({
  namespace: identifier,
  name: identifier,
  description: z.string().max(16_384),
  repeatable: z.boolean().optional(),
});
const reportSchema = z.object({ directory: directorySchema, tools: z.array(toolSchema).max(10_000) });
const serversSchema = z.object({
  location: z.object({ directory: directorySchema }),
  data: z.array(z.object({
    name: identifier,
    status: z.discriminatedUnion('status', [
      z.object({ status: z.literal('connected') }),
      z.object({ status: z.literal('pending') }),
      z.object({ status: z.literal('disabled') }),
      z.object({ status: z.literal('failed'), error: z.string() }),
      z.object({ status: z.literal('needs_auth'), error: z.string() }),
    ]),
  })).max(1000),
});
type Tool = z.infer<typeof toolSchema>;
export type McpToolReport = z.input<typeof reportSchema>;
type ProjectToolsDependencies = {
  readonly resolveProjectDirectory: (projectId: string) => Promise<string | null>;
  readonly createClient: (directory?: string) => {
    readonly mcp: Pick<SessionClient['mcp'], 'list'>;
    readonly location: Pick<SessionClient['location'], 'get'>;
    readonly permission: { readonly saved: Pick<SessionClient['permission']['saved'], 'list' | 'remove'> };
  };
  readonly isExternalOpenCode: () => boolean;
};
const failure = (message: string, statusCode: number) => Object.assign(new Error(message), { statusCode });

export const normalizeMcpNamespace = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, '_');

const READING_WORDS = new Set(['describe', 'fetch', 'find', 'get', 'list', 'lookup', 'query', 'read', 'search', 'show', 'view']);
const CHANGING_WORDS = new Set([
  'add', 'apply', 'archive', 'assign', 'close', 'create', 'delete', 'disable', 'edit', 'enable', 'move', 'patch', 'put', 'remove', 'rename',
  'replace', 'reset', 'save', 'set', 'toggle', 'transition', 'update', 'upload', 'upsert', 'write',
]);

export const isReadOnlyTool = ({ name, repeatable = false }: Pick<Tool, 'name' | 'repeatable'>) => {
  if (!repeatable) return false;
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/);
  const verb = words.find((word) => READING_WORDS.has(word) || CHANGING_WORDS.has(word));
  return verb === undefined || READING_WORDS.has(verb);
};

export const createMcpToolsRuntime = ({ resolveProjectDirectory, createClient, isExternalOpenCode }: ProjectToolsDependencies) => {
  const catalogs = new Map<string, readonly Tool[]>();
  const report = (payload: McpToolReport) => {
    const parsed = reportSchema.safeParse(payload);
    if (!parsed.success) throw failure('Invalid MCP tool catalog report', 400);
    const { directory, tools } = parsed.data;
    if (Buffer.byteLength(JSON.stringify(parsed.data)) > 1_048_576) throw failure('MCP tool catalog exceeds 1 MB', 413);
    if (!catalogs.has(directory) && catalogs.size >= 256) throw failure('MCP tool catalog location limit reached', 503);
    catalogs.set(directory, tools.map((tool) => ({ ...tool, namespace: normalizeMcpNamespace(tool.namespace) })));
  };

  const getProjectTools = async (projectId: string) => {
    const resolved = await resolveProjectDirectory(projectId);
    if (!resolved) throw failure('Project not found', 404);
    const directory = directorySchema.parse(resolved);
    const external = isExternalOpenCode();
    const result = serversSchema.parse(await createClient(directory).mcp.list({ location: { directory } }));
    if (result.location.directory !== directory) throw failure('MCP server list returned a different directory', 502);
    const catalog = external ? undefined : catalogs.get(directory);
    const toolsByNamespace = new Map<string, Omit<Tool, 'namespace'>[]>();
    for (const tool of catalog ?? []) {
      const tools = toolsByNamespace.get(tool.namespace) ?? [];
      tools.push({ name: tool.name, description: tool.description });
      toolsByNamespace.set(tool.namespace, tools);
    }
    return {
      status: external ? 'external' : catalog === undefined ? 'loading' : 'ready',
      servers: result.data.map((server) => ({
        name: server.name,
        status: server.status.status,
        tools: toolsByNamespace.get(normalizeMcpNamespace(server.name)) ?? [],
      })),
    };
  };

  const getServerTools = async (name: string, directory: string | null) => {
    const list = await createClient(directory ?? undefined).mcp.list(directory ? { location: { directory } } : undefined);
    const { location, data } = serversSchema.parse(list);
    if (directory && location.directory !== directorySchema.parse(directory)) throw failure('MCP server list returned a different directory', 502);
    const catalog = isExternalOpenCode() ? undefined : catalogs.get(location.directory);
    const namespace = normalizeMcpNamespace(name);
    return {
      status: isExternalOpenCode() ? 'external' as const : catalog === undefined ? 'loading' as const : 'ready' as const,
      server: data.find((server) => server.name === name)?.status.status ?? null,
      tools: (catalog ?? []).filter((tool) => tool.namespace === namespace)
        .map((tool) => ({ name: tool.name, description: tool.description, readOnly: isReadOnlyTool(tool) })),
    };
  };

  const forgetApprovals = async (actions: ReadonlySet<string>, directory: string | null) => {
    if (!actions.size) return;
    const { location, permission: { saved } } = createClient();
    const project = directory ? (await location.get({ location: { directory } })).project.id : null;
    const approvals = (await saved.list()).filter(({ action, projectID }) => actions.has(action) && (!project || projectID === project));
    await Promise.all(approvals.map(({ id }) => saved.remove({ id })));
  };

  return { report, getProjectTools, getServerTools, forgetApprovals, clear: () => catalogs.clear() };
};
