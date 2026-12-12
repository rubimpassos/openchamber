import { botItemSchema } from './schema.js';

type BotAlert = {
  readonly kind: 'bot'; readonly priority: 'high'; readonly requestId: string;
  readonly action: { readonly type: 'bots'; readonly projectId: string; readonly itemId: string };
  readonly title: string; readonly body: string; readonly sessionId: string | null;
  readonly directory: string | null; readonly critical: boolean;
};
type AttentionOptions<NotifyResult> = {
  readonly notify: (payload: BotAlert) => NotifyResult | Promise<NotifyResult>;
};
type AttentionInput = { readonly projectId: string; readonly item: unknown; readonly critical?: boolean };

export function createBotAttention<NotifyResult>({ notify }: AttentionOptions<NotifyResult>) {
  if (!(notify instanceof Function)) {
    throw new TypeError('Bot attention requires a notify owner');
  }
  // Only suppress repeated live alerts. Durable attention belongs to the item store.
  const delivered = new Map<string, string>();
  return {
    async sync({ projectId, item: candidate, critical = false }: AttentionInput) {
      const item = botItemSchema.parse(candidate);
      const target = { projectId, itemId: item.id };
      const key = JSON.stringify([projectId, item.id]);
      const fingerprint = JSON.stringify([item.state, item.title, item.wait?.reason, item.wait?.since, item.sessions, item.worktree]);
      if (item.state !== 'needs-you' && item.state !== 'waiting-answer') delivered.delete(key);
      if (critical || ((item.state === 'needs-you' || item.state === 'waiting-answer') && delivered.get(key) !== fingerprint)) {
        await notify({
          kind: 'bot', priority: 'high', requestId: item.id,
          action: { type: 'bots', ...target },
          title: item.title, body: item.wait?.reason ?? item.state,
          sessionId: item.sessions.fixing ?? item.sessions.investigation ?? item.sessions.judge ?? null,
          directory: item.worktree ?? null, critical,
        });
        delivered.set(key, fingerprint);
      }
    },
  };
}
