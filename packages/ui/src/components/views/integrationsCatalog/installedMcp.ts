import { GLOBAL_TARGET } from '@/components/sections/shared/projectTarget';
import { configuredServerState, protectedServerState, type McpServerState } from '@/components/sections/mcp/mcpServerState';
import type { ProtectedCard } from '@/components/sections/mcp/protectedMcpCards';
import type { McpServerStatus } from '@/lib/opencode/model';
import type { McpScope, McpServerWithScope } from '@/stores/mcpConfigResponse';

export type ConfiguredMcp = {
  readonly kind: 'configured';
  readonly server: McpServerWithScope;
  readonly directory: string | null;
  readonly places: readonly { readonly directory: string | null; readonly scope: McpScope }[];
};

export type InstalledMcp = { readonly kind: 'protected'; readonly card: ProtectedCard } | ConfiguredMcp;

type Elsewhere = readonly { readonly directory: string; readonly servers: readonly McpServerWithScope[] }[];
type ConfiguredAccounts = ReadonlyMap<string, readonly ConfiguredMcp[]>;

const addressOf = (server: McpServerWithScope) => server.type === 'remote' ? server.url : undefined;

export const installedMcpUrl = (installed: InstalledMcp): string | undefined => {
  if (installed.kind === 'configured') return addressOf(installed.server);
  const { target } = installed.card.connection;
  return target.kind === 'url' ? target.label : undefined;
};

export const installedMcpKey = (installed: InstalledMcp): string =>
  installed.kind === 'protected' ? installed.card.connection.id : addressOf(installed.server) ?? installed.server.name;

export const installedMcpState = (
  installed: InstalledMcp, { blocked, runtime }: { readonly blocked: boolean; readonly runtime: McpServerStatus | undefined },
): McpServerState => {
  const status = runtime?.status.status;
  if (installed.kind === 'configured') return configuredServerState({ enabled: installed.server.disabled !== true, blocked, status });
  const { card } = installed;
  return protectedServerState(card, { effective: card.use === 'global' || card.use === 'project', blocked, status });
};

export const accountUrl = (url: string, taken: readonly (string | undefined)[]): string => {
  let next = url;
  for (let count = 2; taken.includes(next); count += 1) next = `${url}#account-${count}`;
  return next;
};

export const configuredMcpAccounts = (servers: readonly McpServerWithScope[], elsewhere: Elsewhere, shared: readonly McpServerWithScope[]): ConfiguredAccounts => {
  const accounts = new Map<string, readonly ConfiguredMcp[]>();
  const add = (server: McpServerWithScope, directory: string | null) => {
    const known = accounts.get(server.name) ?? [];
    const place = { directory, scope: server.scope ?? 'user' };
    const same = known.find((account) => addressOf(account.server) === addressOf(server));
    accounts.set(server.name, same
      ? known.map((account) => account === same ? { ...account, places: [...account.places, place] } : account)
      : [...known, { kind: 'configured', server, directory, places: [place] }]);
  };
  for (const server of servers) add(server, null);
  for (const { directory, servers: own } of elsewhere) {
    for (const server of own) if (server.scope === 'local') add(server, directory);
  }
  for (const server of shared) {
    const places = (accounts.get(server.name) ?? []).flatMap((account) => account.places);
    if (!places.some(({ scope }) => scope === 'user')) add(server, GLOBAL_TARGET);
  }
  return accounts;
};

export const installedMcpServers = (cards: readonly ProtectedCard[], configured: ConfiguredAccounts) => {
  const installed = new Map<string, InstalledMcp>();
  const addCards = (use: ProtectedCard['use']) => {
    for (const card of cards) if (card.use === use) installed.set(card.name, { kind: 'protected', card });
  };
  addCards('unused');
  addCards('elsewhere');
  addCards('off-here');
  for (const [name, [account]] of configured) installed.set(name, account);
  addCards('global');
  addCards('project');
  return installed;
};
