import React from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/lib/i18n';
import { useBotsRuntime } from '@/lib/botsRuntime';
import { botSetupProposalId } from '@/lib/bots/setup-call';
import { createBotFromSetup, reviewBotSetup, type BotSetupReview } from '@/lib/bots/setup';
import type { ToolPart } from '@/lib/opencode/model';
import { useToolContentCompletion } from '@/components/chat/message/parts/useToolContentCompletion';
import { BotEditor } from './BotEditor';
import { useBotAction } from './useBotRequest';

export function BotSetupCard({ part }: { readonly part: ToolPart }) {
  const runtime = useBotsRuntime();
  return <BotSetupVisit key={runtime.generation} part={part} />;
}
function BotSetupVisit({ part }: { readonly part: ToolPart }) {
  const { t } = useI18n();
  const completion = useToolContentCompletion(part, true);
  const proposalId = botSetupProposalId(part.tool, part.state);
  const [review, setReview] = React.useState<BotSetupReview | null>(null);
  const [created, setCreated] = React.useState(false);
  const action = useBotAction();
  const open = () => action.run(async () => {
    if (!proposalId) return;
    const result = await reviewBotSetup({ proposalId, sessionId: part.sessionID, callId: part.callID });
    if (!action.isActive()) return;
    if (result.kind === 'created') setCreated(true);
    else setReview(result);
  });
  return <div className="my-2 space-y-2">
    {created ? <p className="typography-meta" role="status">{t('bots.setup.created')}</p>
      : <Button variant="outline" size="sm" disabled={action.busy || !proposalId} onClick={() => void open()}>{t('bots.setup.review')}</Button>}
    {completion.status === 'failed' ? <Button variant="ghost" size="sm" onClick={completion.retry}>{t('bots.retry')}</Button> : null}
    <div className="min-h-5 typography-meta" role={action.error ? 'alert' : 'status'}>
      {action.error ? <span className="text-[var(--status-error-text)]">{action.error}</span> : null}
    </div>
    <Dialog open={review !== null} onOpenChange={(value) => { if (!value) setReview(null); }}>
      <DialogContent className="max-w-xl max-h-[85dvh] overflow-y-auto">
        <DialogTitle>{t('bots.setup.review')}</DialogTitle>
        {review ? <BotEditor review={review} onClose={() => setReview(null)} onCreate={async () => {
          await createBotFromSetup(review.reviewId);
          if (action.isActive()) { setCreated(true); setReview(null); }
        }} /> : null}
      </DialogContent>
    </Dialog>
  </div>;
}
