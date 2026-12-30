import { emptyMcpDraft, mcpDraftOf } from '@/components/sections/mcp/mcpDraft';
import { definitionFromForm, emptyProtectedForm } from '@/components/sections/mcp/protectedMcpForm';
import { interpolateCatalogTokens } from '@/lib/integrations-catalog/inputs';
import type { CatalogEntry, CatalogMcpComponent } from '@/lib/integrations-catalog/registry';
import type { McpServerWithScope } from '@/stores/mcpConfigResponse';
import type { McpDraft } from '@/stores/useMcpConfigStore';

type Remote = NonNullable<CatalogMcpComponent['remote']>;

const tokenHeaderOf = ({ tokenHeader, tokenOptional }: Remote, token: string) =>
  tokenHeader && (token || !tokenOptional) ? { name: tokenHeader.name, prefix: tokenHeader.valuePrefix ?? '', token } : null;

export const buildCatalogMcpDraft = (entry: CatalogEntry, component: CatalogMcpComponent, values: Record<string, string>, token: string): McpDraft => {
  const base = emptyMcpDraft(entry.id);
  if (component.remote) {
    const header = tokenHeaderOf(component.remote, token.trim());
    return {
      ...base,
      type: 'remote',
      url: interpolateCatalogTokens(component.remote.url, values),
      headers: header ? [{ key: header.name, value: `${header.prefix}${header.token}` }] : [],
    };
  }
  const local = component.local;
  return {
    ...base,
    type: 'local',
    command: local ? local.command.map((part) => interpolateCatalogTokens(part, values)) : [],
    timeoutStartup: local?.timeoutMs ? String(local.timeoutMs) : '',
  };
};

export const copyMcpDraft = (server: McpServerWithScope): McpDraft => {
  const draft = mcpDraftOf(server);
  return { ...draft, disabled: false, ...(draft.oauthClientId ? null : { oauthRedirectUri: '', oauthCallbackPort: '' }) };
};

export const buildCatalogProtectedDefinition = (
  name: string, component: CatalogMcpComponent & { remote: Remote }, values: Record<string, string>, token: string,
): ReturnType<typeof definitionFromForm> => {
  const form = emptyProtectedForm(name, 'http');
  const header = tokenHeaderOf(component.remote, token.trim());
  return definitionFromForm({
    ...form,
    url: interpolateCatalogTokens(component.remote.url, values),
    headers: header ? [{ name: header.name, kind: 'secret', text: '', prefix: header.prefix, slot: null, stored: false, secret: header.token }] : [],
    oauth: { ...form.oauth, enabled: component.auth === 'oauth' },
  });
};
