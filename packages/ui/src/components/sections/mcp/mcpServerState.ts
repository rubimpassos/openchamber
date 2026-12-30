import type { I18nKey } from '@/lib/i18n';
import type { McpServerStatus } from '@/lib/opencode/model';
import { catalogEntryOfServer } from '@/lib/integrations-catalog/inputs';
import type { ProtectedConnection } from './protectedMcp';
import type { protectedCards } from './protectedMcpCards';

export type McpServerState =
  | 'connected' | 'connecting' | 'needs_sign_in' | 'needs_credential' | 'failed'
  | 'off' | 'off_here' | 'blocked' | 'ready' | 'unknown';

export type McpStatusTone = 'success' | 'warning' | 'error' | 'neutral';

export const MCP_STATE_LABELS = {
  connected: { key: 'settings.mcp.page.status.label.connected', tone: 'success' },
  connecting: { key: 'settings.mcp.grid.status.pending', tone: 'neutral' },
  needs_sign_in: { key: 'settings.mcp.protected.credential.authorizationRequired', tone: 'warning' },
  needs_credential: { key: 'settings.mcp.protected.credential.missing', tone: 'warning' },
  failed: { key: 'settings.mcp.page.status.label.failed', tone: 'error' },
  off: { key: 'settings.mcp.list.off', tone: 'neutral' },
  off_here: { key: 'settings.mcp.protected.use.offHere', tone: 'neutral' },
  blocked: { key: 'settings.mcp.grid.status.blockedByPolicy', tone: 'warning' },
  ready: { key: 'settings.mcp.protected.credential.ready', tone: 'neutral' },
} as const satisfies Record<Exclude<McpServerState, 'unknown'>, { key: I18nKey; tone: McpStatusTone }>;

export const readMcpStatusError = (server: McpServerStatus | undefined): string | undefined =>
  server?.status.status === 'failed' || server?.status.status === 'needs_auth' ? server.status.error : undefined;

type RuntimeStatus = McpServerStatus['status']['status'] | undefined;

const runtimeState = (status: RuntimeStatus): McpServerState => {
  switch (status) {
    case 'connected': return 'connected';
    case 'failed': return 'failed';
    case 'needs_auth': return 'needs_sign_in';
    case 'pending': return 'connecting';
    case 'disabled': return 'off';
    default: return 'unknown';
  }
};

export const configuredServerState = ({ enabled, blocked, status }: {
  readonly enabled: boolean; readonly blocked: boolean; readonly status: RuntimeStatus;
}): McpServerState => {
  if (blocked) return 'blocked';
  return enabled ? runtimeState(status) : 'off';
};

export const protectedServerState = (
  { connection, use }: {
    readonly connection: Pick<ProtectedConnection, 'enabled' | 'credential'>;
    readonly use: ReturnType<typeof protectedCards>[number]['use'];
  },
  { effective, blocked, status }: { readonly effective: boolean; readonly blocked: boolean; readonly status: RuntimeStatus },
): McpServerState => {
  if (!connection.enabled || use === 'unused') return 'off';
  if (use === 'off-here') return 'off_here';
  if (connection.credential === 'missing') return 'needs_credential';
  if (connection.credential === 'authorization_required') return 'needs_sign_in';
  if (!effective) return 'ready';
  return blocked ? 'blocked' : runtimeState(status);
};

export const describeMcpServer = (name: string, url: string | undefined) => {
  const added = catalogEntryOfServer(name, url);
  return {
    title: added?.entry.name ?? name,
    catalog: added !== null,
    account: added?.entry.accountKey ? { key: added.entry.accountKey, inputs: added.inputs } : null,
  };
};

export const mcpServerHost = (url: string): string => URL.parse(url)?.host || url;
