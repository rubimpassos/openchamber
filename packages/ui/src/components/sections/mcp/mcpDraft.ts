import type { McpServerWithScope } from '@/stores/mcpConfigResponse';
import { codemodeChoiceOf, envRecordToArray, poolChoiceOf, type McpDraft, type McpOAuthConfig } from '@/stores/useMcpConfigStore';

export const normalizeMcpServerName = (value: string): string =>
  value.toLowerCase().replace(/[^a-z0-9_-]/g, '-');

export const normalizeImportedMcpServerName = (value: string): string =>
  normalizeMcpServerName(value.trim()).replace(/^[-_]+|[-_]+$/g, '');

export const MCP_DRAFT_OAUTH_UNSET = {
  oauthEnabled: true,
  oauthClientId: '',
  oauthClientSecret: '',
  oauthScope: '',
  oauthRedirectUri: '',
  oauthCallbackPort: '',
} as const satisfies Pick<McpDraft, 'oauthEnabled' | 'oauthClientId' | 'oauthClientSecret' | 'oauthScope' | 'oauthRedirectUri' | 'oauthCallbackPort'>;

export const emptyMcpDraft = (name: string): McpDraft => ({
  name,
  scope: 'user',
  type: 'local',
  command: [],
  url: '',
  environment: [],
  headers: [],
  ...MCP_DRAFT_OAUTH_UNSET,
  oauthAuthServerMetadataUrl: '',
  protocol: 'auto',
  timeoutStartup: '',
  timeoutCatalog: '',
  timeoutExecution: '',
  codemode: 'default',
  disabled: false,
});

export type McpOAuthCarried = Pick<
  McpDraft,
  'oauthEnabled' | 'oauthClientId' | 'oauthClientSecret' | 'oauthScope' | 'oauthRedirectUri' | 'oauthCallbackPort'
>;

export const readCarriedOAuth = (oauth: McpOAuthConfig | false | undefined): McpOAuthCarried => {
  if (oauth === false) return { ...MCP_DRAFT_OAUTH_UNSET, oauthEnabled: false };
  if (!oauth) return MCP_DRAFT_OAUTH_UNSET;
  return {
    oauthEnabled: true,
    oauthClientId: oauth.client_id ?? '',
    oauthClientSecret: oauth.client_secret ?? '',
    oauthScope: oauth.scope ?? '',
    oauthRedirectUri: oauth.redirect_uri ?? '',
    oauthCallbackPort: oauth.callback_port === undefined ? '' : String(oauth.callback_port),
  };
};

const milliseconds = (value: number | undefined): string => value === undefined ? '' : String(value);

export const mcpDraftOf = (server: McpServerWithScope): McpDraft => {
  const local = server.type === 'local' ? server : null;
  const remote = server.type === 'remote' ? server : null;
  return {
    ...emptyMcpDraft(server.name),
    scope: server.scope ?? 'user',
    type: server.type,
    command: local?.command ?? [],
    cwd: local?.cwd ?? '',
    url: remote?.url ?? '',
    environment: envRecordToArray(server.environment),
    headers: envRecordToArray(remote?.headers),
    ...readCarriedOAuth(remote?.oauth),
    oauthAuthServerMetadataUrl: (remote?.oauth || null)?.auth_server_metadata_url ?? '',
    protocol: server.protocol ?? 'auto',
    timeoutStartup: milliseconds(server.timeout?.startup),
    timeoutCatalog: milliseconds(server.timeout?.catalog),
    timeoutExecution: milliseconds(server.timeout?.execution),
    codemode: codemodeChoiceOf(server.codemode),
    pool: poolChoiceOf(server.pool),
    disabled: server.disabled === true,
  };
};
