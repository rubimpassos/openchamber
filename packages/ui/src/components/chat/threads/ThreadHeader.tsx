import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { useThreadView } from '@/hooks/useLeadView';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useSessionTodos } from '@/stores/useSessionTodosStore';
import { useUIStore } from '@/stores/useUIStore';
import { CHAT_STRIP_BUTTON_CLASS, chatStripClass } from '../column/chatStrip';
import { useLoadSessionTodos } from '../work-status/useLoadSessionTodos';
import { ThreadRefs } from './LeadThreads';
import { artifactsOf } from '@/lib/sessionArtifacts';
import { ArtifactCards } from './ThreadArtifacts';
import { ThreadSteps } from './ThreadSteps';

const Summary: React.FC<{ sessionId: string; directory: string }> = ({ sessionId, directory }) => {
  const session = useGlobalSessionsStore((state) => state.entityById.get(sessionId));
  useLoadSessionTodos(sessionId, directory, true);
  const steps = useSessionTodos(sessionId);
  return (
    <div className="flex max-h-[40%] shrink-0 flex-col gap-2 overflow-y-auto px-4 pb-2 typography-meta empty:hidden" data-thread-summary="">
      {steps.length > 0 ? <div className="rounded-xl bg-[var(--surface-subtle)] px-4 py-3"><ThreadSteps sessionId={sessionId} directory={directory} line="" /></div> : null}
      {session ? <ThreadRefs session={session} connected={false} /> : null}
      {session ? <ArtifactCards artifacts={artifactsOf([session])} className="overflow-x-auto" /> : null}
    </div>
  );
};

export function ThreadHeader({ sessionId, directory, onBack }: { sessionId: string; directory: string; onBack: (leadId: string) => void }) {
  const { t } = useI18n();
  const mobile = useUIStore((state) => state.isMobile);
  const { leadId, activity, toggle } = useThreadView(sessionId);
  if (!leadId) return null;
  return (
    <>
      <div data-chat-strip="" data-thread-header="" className={chatStripClass(mobile)}>
        <button type="button" className={cn(CHAT_STRIP_BUTTON_CLASS, 'flex items-center gap-1')} onClick={() => onBack(leadId)}>
          <Icon name="arrow-left-s" className="size-4 shrink-0 rtl:-scale-x-100" />
          <span className="truncate">{t('chat.threads.title')}</span>
        </button>
        <div className="flex h-full shrink-0 items-center whitespace-nowrap">
          <button type="button" className={CHAT_STRIP_BUTTON_CLASS} aria-pressed={!activity} onClick={activity ? toggle : undefined}>{t('layout.mainTab.chat')}</button>
          <span aria-hidden="true" className="text-muted-foreground">/</span>
          <button type="button" className={CHAT_STRIP_BUTTON_CLASS} aria-pressed={activity} onClick={activity ? undefined : toggle}>{t('references.picker.preview.activity')}</button>
        </div>
      </div>
      {activity ? null : <Summary sessionId={sessionId} directory={directory} />}
    </>
  );
}
