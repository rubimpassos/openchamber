import { z } from 'zod';
import { hasSettingsCheckout } from '@/hooks/useSettingsDirectory';
import { locationOf } from '@/lib/locations/location';
import { runtimeFetch } from '@/lib/runtime-fetch';
import type { McpScope } from '@/stores/mcpConfigResponse';
import type { McpUse } from './protectedMcpUse';

export const MCP_TOOL_EFFECTS = ['allow', 'ask', 'deny'] as const;
export type McpToolEffect = (typeof MCP_TOOL_EFFECTS)[number];
export type McpToolEffects = Readonly<Record<string, McpToolEffect>>;

const catalogSchema = z.object({
  status: z.enum(['loading', 'ready', 'external']),
  server: z.enum(['connected', 'pending', 'disabled', 'failed', 'needs_auth']).nullable(),
  tools: z.array(z.object({
    name: z.string(), description: z.string(), readOnly: z.boolean(), effect: z.enum(MCP_TOOL_EFFECTS),
  })),
});
export type McpTool = z.infer<typeof catalogSchema>['tools'][number];

export const mcpToolsUrl = (server: string, directory: string | null, everyProject: boolean) => {
  const query = new URLSearchParams();
  if (directory) query.set('directory', directory);
  if (everyProject) query.set('scope', 'global');
  return `/api/config/mcp/${encodeURIComponent(server)}/tools${query.size ? `?${query}` : ''}`;
};

export const requestMcpTools = async (url: string, directory: string | null, init: RequestInit) => {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (directory) headers.set('x-opencode-directory', directory);
  const response = await runtimeFetch(url, { ...init, headers });
  if (response.status === 404 || response.status === 501) return null;
  if (!response.ok) throw new Error(`MCP tools answered ${response.status}`);
  return catalogSchema.parse(await response.json());
};

export const configuredServerUse = (scope: McpScope, directory: string | null, projects: readonly { readonly path: string }[]): McpUse => {
  const everywhere = scope === 'user';
  if (everywhere && locationOf(directory).kind === 'local') return { everywhere, directories: projects.map(({ path }) => path) };
  return { everywhere, directories: directory && hasSettingsCheckout(directory) ? [directory] : [] };
};
