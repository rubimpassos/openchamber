import React from 'react';

import { SimpleMarkdownRenderer } from '@/components/chat/MarkdownRenderer';
import { Button, ButtonFeedback } from '@/components/ui/button';
import { PauseClock } from '@/components/ui/pause-clock';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { isVSCodeRuntime } from '@/lib/desktop';
import { MobileWorkspaceContext, openMobileWorkspace } from '@/lib/mobileWorkspaceTabs';
import { useLeaveWorkStatus } from '../work-status/leaveWorkStatus';
import { useContextWindowStore } from '@/lib/contextWindow/store';
import { shownContextModes } from '@/lib/workspace/zones';
import { normalizeContextPanelDirectoryKey, useUIStore } from '@/stores/useUIStore';
import { ContextPanelHeaderToolbar } from '@/components/layout/contextPanelHeaderSlot';
import { PanelViewHeader } from '@/components/layout/PanelViewHeader';
import { SubagentsPanel } from '../subagents/SubagentsPanel';
import { LeadSettings } from './LeadResults';
import { useOverview } from './useOverview';
import { LeadScope } from './LeadScope';
import { useProjectSchedules } from '@/hooks/useLeadProject';
import { useProjectContextOwner } from '@/hooks/useProjectContextOwner';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useLeadView } from '@/hooks/useLeadView';
import { useMinuteTickerNow } from '@/hooks/useDurationTicker';
import { useI18n } from '@/lib/i18n';
import { answeredQuestionKey } from '@/lib/sessionLead';
import { cn } from '@/lib/utils';
import { useSessionSelector } from '@/sync/live-session-hooks';
import type { Session } from '@/lib/opencode/model';
import { useSessionRecordDemand } from '@/sync/use-sync';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { isDecided } from './leadDigestDraft';
import { useLeadVisible, useVisibleDigest } from '@/hooks/useLeadOverview';
import { AnsweredQuestionCard, LeadQuestionCard } from './LeadQuestionCard';
import { useDigest, useLeadAnswers, type LeadProps } from './useLeadAnswers';
import { leadTabOf, openLeadThreads, showLeadPanel, useLeadTab } from './leadTab';
import { LeadTrackRow } from './LeadTrackRow';
import { useLeadChildren, type LeadChild } from './leadTracks';
import { CHAT_STRIP_BUTTON_CLASS, chatStripClass } from './chatStrip';
import { useShownSession } from './useShownSession';
import { ThreadHeader } from '../threads/ThreadHeader';
import { LeadContext } from '../threads/LeadContext';
import { LeadSchedules } from '../threads/LeadSchedules';
import { LeadThreads } from '../threads/LeadThreads';
import { useLeadThreads } from '../threads/useLeadThreads';

type Translate = ReturnType<typeof useI18n>['t'];

const MINUTE_MS = 60_000;

const relativeTime = (t: Translate, at: number, now: number): string => {
  const minutes = Math.floor(Math.max(0, now - at) / MINUTE_MS);
  if (minutes < 1) return t('common.relative.justNow');
  if (minutes < 60) return t('common.relative.minutesAgoShort', { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('common.relative.hoursAgoShort', { count: hours });
  return t('common.relative.daysAgoShort', { count: Math.floor(hours / 24) });
};

const SectionTitle: React.FC<{ waiting?: boolean; children: React.ReactNode }> = ({ waiting = false, children }) => (
  <h3 className={cn('typography-micro font-medium', waiting ? 'text-status-warning' : 'text-muted-foreground')}>{children}</h3>
);

const ItemText: React.FC<{ text: string }> = ({ text }) => (
  <SimpleMarkdownRenderer content={text} className="typography-meta text-foreground [&_p]:my-0" enableFileReferences={false} />
);

const SuggestionItem: React.FC<{
  item: string;
  sent: boolean | undefined;
  draft: boolean | undefined;
  disabled: boolean;
  onDecide: (accepted: boolean) => void;
}> = ({ item, sent, draft, disabled, onDecide }) => {
  const { t } = useI18n();
  return (
    <li className="flex flex-wrap items-start gap-2" data-lead-suggestion="">
      <div className="min-w-0 flex-[1_1_10rem] py-0.5"><ItemText text={item} /></div>
      {sent !== undefined ? (
        <span className="shrink-0 py-0.5 typography-micro text-muted-foreground">{t(sent ? 'chat.leadDigest.accepted' : 'chat.leadDigest.declined')}</span>
      ) : (
        <div className="flex shrink-0 items-center gap-1">
          <Button size="xs" variant="chip" aria-pressed={draft === true} disabled={disabled} onClick={() => onDecide(true)}>
            {t('chat.leadDigest.accept')}
          </Button>
          <Button size="xs" variant="chip" aria-pressed={draft === false} disabled={disabled} onClick={() => onDecide(false)}>
            {t('chat.leadDigest.decline')}
          </Button>
        </div>
      )}
    </li>
  );
};

export const LeadContextPanel = React.memo(function LeadContextPanel({ directory }: { directory: string | null }) {
  const sessionId = useSessionUIStore((state) => state.currentSessionId);
  const { key } = useLeadView(sessionId, directory ?? undefined);
  if (!key || !sessionId || !directory) return <SubagentsPanel directory={directory} />;
  return <div className="flex h-full min-h-0 flex-col"><LeadPanel key={key} owner={key} sessionId={sessionId} directory={directory} /></div>;
});

const THREADS_TAB = { id: 'threads', icon: 'list-check-2', labelKey: 'chat.threads.title' } as const;
const CONTEXT_TAB = { id: 'context', icon: 'book-open', labelKey: 'contextPanel.mode.context' } as const;
const SCHEDULED_TAB = { id: 'scheduled', icon: 'calendar-schedule', labelKey: 'chat.threads.scheduled' } as const;
const LEAD_TABS = [
  THREADS_TAB,
  CONTEXT_TAB,
  SCHEDULED_TAB,
  { id: 'overview', icon: 'lead', labelKey: 'overview.title' },
  { id: 'agents', icon: 'ai-agent', labelKey: 'contextPanel.mode.subagents' },
] as const;
const DRAWER_TABS = [
  THREADS_TAB,
  CONTEXT_TAB,
  SCHEDULED_TAB,
  { id: 'overview', icon: 'stack', labelKey: 'chat.questionCard.summaryTab' },
  LEAD_TABS[4],
] as const;

const selectSession = (session: Session | undefined) => session;

function LeadPanel({ onNavigate, ...props }: LeadProps & { onNavigate?: () => void }) {
  const { t } = useI18n();
  const leaveWorkspace = useLeaveWorkStatus();
  const tab = useLeadTab(leadTabOf(props.owner));
  const agents = tab !== 'overview';
  const project = useProjectContextOwner(props.directory);
  const live = useSessionSelector(props.sessionId, props.directory, selectSession);
  const listed = useGlobalSessionsStore((state) => state.entityById.get(props.sessionId));
  const lead = live ?? listed;
  const visible = useLeadVisible();
  const state = useDigest(props.sessionId, props.directory, props.owner, visible && tab !== 'agents');
  const overview = useOverview({
    ...props, agents, digestAt: state.digest?.updatedAt,
    sent: state.current.sentAnswers.size + state.current.sentSuggestions.size,
  });
  const threads = useLeadThreads(props.sessionId, state.digest, state.openQuestions);
  const sessions = React.useMemo(() => [...(lead ? [lead] : []), ...[...threads.values()].flatMap((group) => group.map(({ session }) => session))], [lead, threads]);
  const schedules = useProjectSchedules(project?.id ?? null, visible, Math.max(0, ...sessions.map(({ time }) => time.updated)));
  const tasks = React.useMemo(() => {
    const ids = new Set([props.sessionId, ...sessions.map(({ id }) => id)]);
    return schedules.tasks.filter(({ targetSessionId }) => targetSessionId !== undefined && ids.has(targetSessionId));
  }, [props.sessionId, schedules.tasks, sessions]);
  const waiting = threads.get('waiting')?.length ?? 0;
  const leave = onNavigate ?? leaveWorkspace ?? undefined;
  const shownTabs = (leaveWorkspace ? DRAWER_TABS : LEAD_TABS).filter(({ id }) => id !== 'scheduled' || tasks.length > 0 || schedules.failed || tab === 'scheduled');
  const tabs = (
    <PanelViewHeader tabs={shownTabs} selected={tab} label={t('sessions.sidebar.session.leadMark')}
      badges={{ threads: waiting }}
      onSelect={(next) => useLeadTab.setState({ owner: props.owner, tab: next })}>
      <LeadSettings overview={overview} />
    </PanelViewHeader>
  );
  return (
    <PauseClock paused={!visible}>
      {onNavigate ? <div className="flex min-w-0 shrink-0 ps-2 pe-12 py-2">{tabs}</div> : <ContextPanelHeaderToolbar>{tabs}</ContextPanelHeaderToolbar>}
      {tab === 'agents' ? <SubagentsPanel directory={props.directory} /> : tab === 'threads' ? <LeadThreads groups={threads} onNavigate={leave} directory={props.directory} />
        : tab === 'context' ? <LeadContext leadId={props.sessionId} directory={props.directory} project={project} sessions={sessions} onNavigate={leave} />
        : tab === 'scheduled' ? <LeadSchedules tasks={tasks} failed={schedules.failed} projectId={project?.id ?? null} reload={schedules.reload} onNavigate={leave} />
        : <Overview {...props} summaryTab={!!leaveWorkspace} state={state} overview={overview} onNavigate={leave} />}
    </PauseClock>
  );
}

export function LeadDigestRow({ sessionId, directory, compact, visible = true }: { sessionId: string | null; directory: string | undefined; compact?: boolean; visible?: boolean }) {
  const { key, activity, toggle } = useLeadView(sessionId, directory);
  return key && sessionId && directory
    ? <LeadEntry key={key} owner={key} sessionId={sessionId} directory={directory} compact={compact} visible={visible} activity={activity} toggle={toggle} />
    : sessionId && directory
      ? <ThreadHeader sessionId={sessionId} directory={directory} onBack={(leadId) => openLeadThreads(leadId, directory, false)} />
      : null;
}

export function ShownLeadStrip({ directory: columnDirectory, ...props }: { directory: string | undefined; compact: boolean; visible: boolean }) {
  const { session, early } = useShownSession();
  const directory = early ? session.directory ?? undefined : columnDirectory;
  return <LeadDigestRow key={session.sessionId ?? ''} {...props} sessionId={session.sessionId} directory={directory} />;
}

const stripButton = CHAT_STRIP_BUTTON_CLASS;

function LeadEntry({ compact, activity, toggle, visible, ...props }: LeadProps & { compact?: boolean; visible: boolean; activity: boolean; toggle: () => void }) {
  const { t } = useI18n();
  const { sessionId, directory, owner } = props;
  useSessionRecordDemand(sessionId, visible);
  const mobile = useUIStore((state) => state.isMobile);
  const detached = useContextWindowStore((state) => state.detached);
  const workspace = React.useContext(MobileWorkspaceContext);
  const standalone = workspace === undefined && (compact || mobile || detached || isVSCodeRuntime());
  const [dialog, setDialog] = React.useState(false);
  const { openQuestions } = useDigest(sessionId, directory, owner, visible && !dialog);
  const dir = normalizeContextPanelDirectoryKey(directory);
  const panelOpen = useUIStore((state) => !standalone && shownContextModes(state.contextPanelByDirectory[dir], state.contextSurfaceZones).has('subagents'));
  const open = standalone ? dialog : (workspace === undefined ? panelOpen : workspace === 'lead');
  const openOverview = () => {
    useLeadTab.setState({ owner, tab: 'threads' });
    if (workspace !== undefined) openMobileWorkspace({ tab: 'lead' });
    else if (standalone) setDialog(true);
    else showLeadPanel(dir);
  };
  const waiting = openQuestions.length;
  const needsYou = waiting === 1 ? t('chat.leadDigest.needsYouOne') : t('chat.leadDigest.needsYouMany', { count: waiting });
  return (
    <>
      <div data-chat-strip="" className={chatStripClass(mobile)}>
        <button type="button" data-lead-digest="" aria-expanded={open} onClick={openOverview}
          className={cn(stripButton, 'flex items-center gap-1.5')}>
          <span className="truncate">{t('chat.threads.title')}</span>
          {waiting > 0 ? <span className="shrink-0 typography-micro text-status-warning" title={needsYou}>
            <span aria-hidden="true">{waiting}</span><span className="sr-only">{needsYou}</span>
          </span> : null}
        </button>
        <div className="flex h-full shrink-0 items-center whitespace-nowrap">
          <button type="button" data-lead-chat="" className={stripButton} aria-pressed={!activity} onClick={activity ? toggle : undefined}>
            {t('layout.mainTab.chat')}
          </button>
          <span aria-hidden="true" className="text-muted-foreground">/</span>
          <button type="button" data-lead-activity="" className={stripButton} aria-pressed={activity} onClick={!activity ? toggle : undefined}>
            {t('references.picker.preview.activity')}
          </button>
        </div>
      </div>
      {standalone ? <Dialog open={dialog} onOpenChange={setDialog}>
        <DialogContent className="h-[85dvh] gap-0 overflow-hidden p-0" initialFocus={false}>
          <DialogTitle className="sr-only">{t('overview.title')}</DialogTitle>
          {dialog ? <LeadPanel {...props} onNavigate={() => setDialog(false)} /> : null}
        </DialogContent>
      </Dialog> : null}
    </>
  );
}

function DigestItems({ items, children }: {
  items: readonly { sessionId?: string }[];
  children: (byId: ReadonlyMap<string, LeadChild>, now: number) => React.ReactNode;
}) {
  const visible = useLeadVisible();
  const byId = useLeadChildren(visible ? items.flatMap(item => item.sessionId ? [item.sessionId] : []) : []);
  const now = useMinuteTickerNow(visible && items.length > 0);
  return children(useVisibleDigest(visible, byId), now);
}

const Overview = ({ sessionId, directory, owner, onNavigate, state, overview, summaryTab }: LeadProps & {
  summaryTab: boolean;
  onNavigate?: () => void;
  state: ReturnType<typeof useDigest>;
  overview: ReturnType<typeof useOverview>;
}) => {
  const { t } = useI18n();
  const { digest, replies, openQuestions } = state;
  const tracks = React.useMemo(() => {
    const directions = new Set(overview.data?.directions?.map(({ id }) => id));
    return digest?.tracks.filter((track) => !directions.has(track.id)) ?? [];
  }, [digest, overview.data?.directions]);
  const { draft, suggestions, sentSuggestions, sentCards, staged, sending, send, pick, answerWithNote, reopen, writeNote, judge } = useLeadAnswers({ sessionId, directory, owner }, state);
  const news = digest?.news.filter((item) => replies.lastOwnAt === null || item.at > replies.lastOwnAt) ?? [];
  const openChild = (child: LeadChild) => {
    onNavigate?.();
    useSessionUIStore.getState().setCurrentSession(child.session.id, child.session.directory ?? null);
  };

  const questions = (
    <>
        {openQuestions.length + sentCards.length > 0 ? (
          <section className="flex flex-col gap-1.5">
            <SectionTitle waiting={openQuestions.length > 0}>{t('chat.leadDigest.needsYou')}</SectionTitle>
            <ul className="flex flex-col gap-2">
              <DigestItems items={openQuestions}>{(childrenById, now) => openQuestions.map((item) => {
                const key = answeredQuestionKey(item);
                const answer = draft.answers.get(key);
                if (answer && isDecided(answer)) {
                  return <AnsweredQuestionCard key={key} item={item} draft={answer} disabled={sending} onChange={() => reopen(key)} />;
                }
                return (
                  <LeadQuestionCard
                    key={key}
                    item={item}
                    origin={item.sessionId ? childrenById.get(item.sessionId)?.session.title : undefined}
                    age={relativeTime(t, item.at, now)}
                    draft={answer}
                    disabled={sending}
                    onPick={(option) => pick(key, option)}
                    onNote={(note) => writeNote(key, { note })}
                    onOpenNote={() => writeNote(key, { noteOpen: true })}
                    onAnswerWithNote={() => answerWithNote(key)}
                  />
                );
              })}</DigestItems>
              {sentCards.map(({ item, draft: answer }) => (
                <AnsweredQuestionCard key={answeredQuestionKey(item)} item={item} draft={answer} disabled />
              ))}
            </ul>
          </section>
        ) : null}
        {suggestions.length > 0 ? (
          <section className="flex flex-col gap-1">
            <SectionTitle>{t('chat.leadDigest.suggestions')}</SectionTitle>
            <ul className="flex flex-col gap-1.5">
              {suggestions.map((item) => (
                <SuggestionItem
                  key={item}
                  item={item}
                  sent={sentSuggestions.get(item)}
                  draft={draft.suggestions.get(item)}
                  disabled={sending}
                  onDecide={(accepted) => judge(item, accepted)}
                />
              ))}
            </ul>
          </section>
        ) : null}
    </>
  );
  const sendButton = staged > 0 || sending ? (
    <div className="flex shrink-0 justify-end border-t border-[var(--interactive-border)] px-4 py-2">
      <Button size="sm" disabled={staged === 0 || sending} aria-busy={sending} onClick={send}>
        <ButtonFeedback state={sending ? 'pending' : null}>{t('chat.leadDigest.send')}</ButtonFeedback>
      </Button>
    </div>
  ) : null;
  return (
    <LeadScope sessionId={sessionId} directory={directory} overview={overview} onNavigate={onNavigate} count={openQuestions.length}
      questions={questions} send={sendButton} news={news} summaryTab={summaryTab}>
        {tracks.length > 0 ? (
          <section className="flex flex-col gap-1">
            <SectionTitle>{t('chat.leadDigest.now')}</SectionTitle>
            <ul className="-mx-2 flex flex-col">
              <DigestItems items={tracks}>{(childrenById, now) => tracks.map((track) => (
                <LeadTrackRow
                  key={track.id}
                  track={track}
                  child={track.sessionId ? childrenById.get(track.sessionId) : undefined}
                  now={now}
                  onOpen={openChild}
                />
              ))}</DigestItems>
            </ul>
          </section>
        ) : null}
    </LeadScope>
  );
};
