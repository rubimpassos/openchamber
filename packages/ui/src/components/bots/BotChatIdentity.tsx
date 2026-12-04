import React from 'react';
import { useBotSessionScope, type BotPanelScope } from '@/hooks/useBotPanelSession';
import { fetchBotDefinitions } from '@/lib/botsApi';
import { useBotsRuntime } from '@/lib/botsRuntime';
import { useI18n } from '@/lib/i18n';
import { BotAvatar } from './BotAvatar';
import { useBotResource, useBotsRefresh } from './useBotRequest';

export function BotChatIdentity({ sessionId, directory }: { readonly sessionId: string; readonly directory: string | undefined }) {
  const scope = useBotSessionScope(sessionId, directory);
  const runtime = useBotsRuntime();
  return scope ? <Identity key={`${runtime.generation}:${scope.botId}`} scope={scope} /> : null;
}

function Identity({ scope }: { readonly scope: BotPanelScope }) {
  const { t } = useI18n();
  const { botId, stage, item, work } = scope;
  const load = React.useCallback(async () => (await fetchBotDefinitions()).definitions.find((bot) => bot.id === botId) ?? null, [botId]);
  const read = useBotResource(load);
  useBotsRefresh(null, read.refresh);
  const bot = read.data;
  if (!bot) return null;
  return <div data-bot-chat-identity={botId} className="chat-column flex shrink-0 items-center gap-2 py-1.5 typography-ui-label">
    <BotAvatar name={bot.name} avatar={bot.avatar} />
    <bdi className="min-w-0 truncate font-medium">{bot.name}</bdi>
    <span className="shrink-0 typography-meta text-muted-foreground">· {t(stage ? `bots.${stage}` : item || work ? 'bots.context.conversation' : 'bots.sidebar.mainChat')}</span>
  </div>;
}
