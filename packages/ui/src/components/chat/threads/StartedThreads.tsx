import React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import { leadPublications, nextLeadTurnAt } from '@/lib/leadConversation';
import type { Message } from '@/lib/opencode/model';
import { readSessionReport } from '@/lib/sessionLead';
import { isWorkflowAgentSession } from '@/lib/sessionWorkflowMetadata';
import { viewedChildIdsOf } from '@/stores/globalSessionStructure';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useSessionMessagesSelector } from '@/sync/sync-context';
import { useLeadChildren, type LeadChild } from '../column/leadTracks';
import { useOpenChildSession } from '../work-status/useOpenChildSession';
import { startedBetween } from './threadGroups';
import { SentMessages } from './SentMessages';
import { ThreadDots } from './ThreadMark';
import { ThreadStepsHover } from './ThreadSteps';

const SHOWN_THREADS = 8;
const ROW = 'group/thread flex min-w-0 max-w-full items-center gap-1.5 text-start typography-meta text-muted-foreground transition-colors hover:text-foreground';

const Connector = () => <span aria-hidden="true" className="-mt-2 h-2.5 w-2.5 shrink-0 rounded-es-md border-b border-s border-[var(--interactive-border-hover)]" />;

const ThreadLine: React.FC<{ child: LeadChild; onOpen: (child: LeadChild) => void }> = ({ child, onOpen }) => {
  const { t } = useI18n();
  const { session, state } = child;
  const report = readSessionReport(session);
  const line = state?.kind === 'waiting' ? state.waitingFor ?? '' : report?.summary ?? '';
  return (
    <ThreadStepsHover sessionId={session.id} directory={session.directory} line={line}>
      <button type="button" className={ROW} data-started-thread={session.id} onClick={() => onOpen(child)}>
        <Connector />
        <Icon name="chat-3" className="size-3.5 shrink-0" />
        <bdi className="truncate">{session.title || t('chat.workStatus.subagent.untitled')}</bdi>
        {state?.kind === 'working' ? <ThreadDots /> : null}
        {state?.kind === 'asksYou' ? <span className="shrink-0 text-status-warning">{t('chat.leadDigest.track.asksYou')}</span> : null}
        {state?.kind === 'failed' ? <span className="shrink-0 text-status-error">{t('chat.leadDigest.track.failed')}</span> : null}
      </button>
    </ThreadStepsHover>
  );
};

export function StartedThreads({ leadId, directory, from }: { leadId: string; directory: string; from: number }) {
  const { t } = useI18n();
  const metadata = useGlobalSessionsStore((state) => state.entityById.get(leadId)?.metadata);
  const published = React.useMemo(() => leadPublications(metadata), [metadata]);
  const to = useSessionMessagesSelector(leadId, directory, React.useCallback(
    (messages: Message[], state) => nextLeadTurnAt(messages, from, published, (id) => state.part[id]), [from, published]));
  const ids = useGlobalSessionsStore(useShallow((state) => (viewedChildIdsOf(state, leadId) ?? []).filter((id) => {
    const child = state.entityById.get(id);
    return child && !isWorkflowAgentSession(child) && startedBetween(child.time.created, from, to);
  })));
  const children = useLeadChildren(ids);
  const openSession = useOpenChildSession(directory);
  const [open, setOpen] = React.useState(false);
  const rows = [...children.values()].sort((left, right) => left.session.time.created - right.session.time.created);
  const onOpen = ({ session }: LeadChild) => openSession(session.id, session.title, session.directory);
  const folded = rows.length > SHOWN_THREADS && !open;
  return (
    <div className="mt-1.5 flex flex-col items-start gap-1.5 empty:hidden" data-started-threads="">
      {folded ? (
        <button type="button" className={ROW} aria-expanded={false} onClick={() => setOpen(true)}>
          <Connector />
          <Icon name="chat-3" className="size-3.5 shrink-0" />
          {t('chat.threads.count', { count: rows.length })}
          {rows.some((row) => row.state?.kind === 'working') ? <ThreadDots /> : null}
        </button>
      ) : rows.map((child) => <ThreadLine key={child.session.id} child={child} onOpen={onOpen} />)}
      <SentMessages leadId={leadId} directory={directory} from={from} to={to} />
    </div>
  );
}
