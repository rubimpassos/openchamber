import type { ProtectedCard } from '@/components/sections/mcp/protectedMcpCards';
import type { McpServerWithScope } from '@/stores/mcpConfigResponse';

type InstalledMcp =
  | { readonly kind: 'protected'; readonly card: ProtectedCard }
  | { readonly kind: 'configured'; readonly server: McpServerWithScope };

export const installedMcpServers = (cards: readonly ProtectedCard[], servers: readonly McpServerWithScope[]) => {
  const installed = new Map<string, InstalledMcp>();
  const addCards = (use: ProtectedCard['use']) => {
    for (const card of cards) if (card.use === use) installed.set(card.name, { kind: 'protected', card });
  };
  addCards('unused');
  addCards('off-here');
  for (const server of servers) installed.set(server.name, { kind: 'configured', server });
  addCards('global');
  addCards('project');
  return installed;
};
