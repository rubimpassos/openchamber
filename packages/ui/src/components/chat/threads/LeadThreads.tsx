import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { formatSessionCompactDateLabel } from '@/components/session/sidebar/utils';
import { useOpenTrackerItem } from '@/components/sourceBoard/openTrackerItem';
import { SIDEBAR_REF_TOOLTIP_CLOSE_DELAY_MS, SidebarRefLinks } from '@/components/session/sidebar/sessions/SidebarRefLinks';
import { useSessionRefLines, type SessionRefLine } from '@/components/session/sidebar/sessions/useSessionRefLines';
import { Input } from '@/components/ui/input';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { isVSCodeRuntime } from '@/lib/desktop';
import { useI18n } from '@/lib/i18n';
import type { Session } from '@/lib/opencode/model';
import { cn } from '@/lib/utils';
import { useOpenChildSession } from '../work-status/useOpenChildSession';
import { artifactsOf } from '@/lib/sessionArtifacts';
import { ArtifactCards } from './ThreadArtifacts';
import { THREAD_GROUPS, type ThreadGroup } from './threadGroups';
import { ThreadMark } from './ThreadMark';
import { ThreadStepsHover } from './ThreadSteps';
import type { LeadThread } from './useLeadThreads';

const GROUP_LABELS = {
  ready: 'chat.threads.group.ready',
  waiting: 'chat.threads.group.waiting',
  working: 'chat.threads.group.working',
  idle: 'chat.threads.group.idle',
  resolved: 'chat.threads.group.resolved',
} as const satisfies Record<ThreadGroup, string>;

const CHECK_LABELS = {
  pending: 'chat.toolPart.openchamber.pr.status.pending',
  failure: 'chat.toolPart.openchamber.pr.status.failed',
} as const;

const SHOWN_REFS = 4;
const SHOWN_ARTIFACTS = 2;
const STRIP_ARTIFACTS = 6;
const FITTING_ARTIFACTS = 3;

const RefButton: React.FC<{ lines: readonly SessionRefLine[]; directory: string; children: React.ReactNode }> = ({ lines, directory, children }) => {
  const openItem = useOpenTrackerItem();
  const [first] = lines;
  return (
    <Tooltip>
      <TooltipTrigger asChild closeDelay={SIDEBAR_REF_TOOLTIP_CLOSE_DELAY_MS}>
        <button
          type="button"
          data-thread-ref=""
          className="flex items-center gap-1.5 whitespace-nowrap typography-meta text-foreground hover:underline disabled:no-underline"
          disabled={!first.url}
          onClick={(event) => { if (lines.length === 1 && first.url) openItem(first.url, directory, event); }}
        >
          <Icon name={first.icon} className="size-3.5 shrink-0" style={first.color ? { color: first.color } : undefined} />
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent surface="card" side="bottom" align="start" sideOffset={6} className="max-h-80 w-80 max-w-[calc(100vw-2rem)] overflow-y-auto px-3 py-2.5">
        <SidebarRefLinks items={lines} directory={directory} />
      </TooltipContent>
    </Tooltip>
  );
};

export const ThreadRefs: React.FC<{ session: Session; connected?: boolean }> = ({ session, connected = true }) => {
  const { t } = useI18n();
  const { refLines } = useSessionRefLines(session, null, isVSCodeRuntime());
  if (refLines.length === 0) return null;
  const merged = refLines.filter((line) => line.state === 'merged');
  const folded = merged.length > 1 ? merged : [];
  const single = refLines.filter((line) => !folded.includes(line));
  const rest = single.slice(SHOWN_REFS);
  return (
    <div className={cn('relative flex flex-wrap items-center gap-x-4 gap-y-1', connected && 'mt-1.5')}>
      {connected ? <span aria-hidden="true" className="absolute -start-[1.375rem] bottom-1/2 top-[-1.75rem] w-3.5 rounded-es-md border-b border-s border-[var(--interactive-border)]" /> : null}
      {single.slice(0, SHOWN_REFS).map((line) => (
        <RefButton key={line.key} lines={[line]} directory={session.directory}>
          <span className={line.state === 'closed' ? 'line-through' : undefined}>{line.label}</span>
          {line.checks === 'pending' || line.checks === 'failure' ? <span className="text-muted-foreground">{`— ${t(CHECK_LABELS[line.checks])}`}</span> : line.state === 'blocked' && line.status ? <span className="text-muted-foreground">{`— ${line.status}`}</span> : null}
        </RefButton>
      ))}
      {rest.length > 0 ? <RefButton lines={rest} directory={session.directory}>{`+${rest.length}`}</RefButton> : null}
      {folded.length > 0 ? <RefButton lines={folded} directory={session.directory}><span className="text-muted-foreground">{t('chat.threads.merged', { count: folded.length })}</span></RefButton> : null}
    </div>
  );
};

const ThreadRow: React.FC<{ thread: LeadThread; onOpen: (session: Session) => void }> = ({ thread, onOpen }) => {
  const { t } = useI18n();
  const { session, state, group, line } = thread;
  const title = session.title || t('chat.workStatus.subagent.untitled');
  return (
    <li className="relative rounded-xl px-3 py-2.5 transition-colors hover:bg-interactive-hover" data-lead-thread={session.id} data-lead-thread-group={group}>
      <button type="button" aria-label={title} className="absolute inset-0 rounded-xl" onClick={() => onOpen(session)} />
      <div className="pointer-events-none relative flex min-w-0 items-start gap-3 [&_button]:pointer-events-auto">
        <span className="flex h-[1.35em] shrink-0 items-center"><ThreadMark group={group} failed={state?.kind === 'failed'} /></span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-baseline gap-3">
            <ThreadStepsHover sessionId={session.id} directory={session.directory} line={line}>
              <button type="button" className="min-w-0 truncate text-start typography-ui-label text-foreground" onClick={() => onOpen(session)}><bdi>{title}</bdi></button>
            </ThreadStepsHover>
            <span className="ms-auto shrink-0 typography-meta tabular-nums text-muted-foreground">{formatSessionCompactDateLabel(session.time.updated)}</span>
          </div>
          {line ? <p dir="auto" className="m-0 line-clamp-2 typography-meta text-muted-foreground oc-ui-start-align">{line}</p> : null}
          <ThreadRefs session={session} />
          <ArtifactCards artifacts={artifactsOf([session]).slice(0, SHOWN_ARTIFACTS)} onOpen={onOpen} className="mt-2" />
        </div>
      </div>
    </li>
  );
};

export function LeadThreads({ groups, directory, onNavigate }: {
  groups: ReadonlyMap<ThreadGroup, readonly LeadThread[]>;
  directory: string;
  onNavigate?: () => void;
}) {
  const { t } = useI18n();
  const openChild = useOpenChildSession(directory);
  const [query, setQuery] = React.useState('');
  const [toggled, setToggled] = React.useState<ReadonlySet<ThreadGroup>>(() => new Set());
  const [allArtifacts, setAllArtifacts] = React.useState(false);
  const needle = query.trim().toLowerCase();
  const shown = THREAD_GROUPS.flatMap((group) => {
    const threads = (groups.get(group) ?? []).filter(({ session, line }) => !needle || `${session.title}\n${line}`.toLowerCase().includes(needle));
    return threads.length > 0 ? [{ group, threads }] : [];
  });
  const total = THREAD_GROUPS.reduce((sum, group) => sum + (groups.get(group)?.length ?? 0), 0);
  const open = (session: Session) => {
    onNavigate?.();
    openChild(session.id, session.title, session.directory);
  };
  const artifacts = artifactsOf(THREAD_GROUPS.flatMap((group) => (groups.get(group) ?? []).map(({ session }) => session)));
  const toggle = (group: ThreadGroup) => setToggled((current) => {
    const next = new Set(current);
    if (!next.delete(group)) next.add(group);
    return next;
  });
  return (
    <div className="flex h-full min-h-0 flex-col" data-lead-threads="">
      <div className="relative shrink-0 px-3 py-2">
        <Icon name="search" className="pointer-events-none absolute start-5.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="search"
          value={query}
          placeholder={t('chat.threads.search')}
          aria-label={t('chat.threads.search')}
          className="border-transparent bg-[var(--surface-subtle)] ps-8 shadow-none"
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <ScrollableOverlay outerClassName="min-h-0 flex-1" className="px-2 pb-6" disableHorizontal>
        {artifacts.length > 0 && !needle ? (
          <section className="pt-3">
            <div className="flex items-baseline justify-between px-3 pb-2 typography-meta text-muted-foreground">
              <h3 className="m-0 typography-meta font-normal">{t('chat.threads.artifacts')}<span className="tabular-nums">{` · ${artifacts.length}`}</span></h3>
              {artifacts.length > FITTING_ARTIFACTS ? (
                <button type="button" aria-expanded={allArtifacts} className="transition-colors hover:text-foreground" onClick={() => setAllArtifacts(!allArtifacts)}>
                  {t(allArtifacts ? 'gitView.integrate.showLess' : 'gitView.integrate.showAll')}
                </button>
              ) : null}
            </div>
            <ArtifactCards artifacts={allArtifacts ? artifacts : artifacts.slice(0, STRIP_ARTIFACTS)} onOpen={open} className={cn('px-3 pb-1', allArtifacts ? 'flex-wrap' : 'overflow-x-auto scrollbar-none')} />
          </section>
        ) : null}
        {shown.length === 0 ? (
          <p className="px-3 py-6 typography-meta text-muted-foreground">{t(total === 0 ? 'chat.threads.empty' : 'chat.threads.noResults')}</p>
        ) : shown.map(({ group, threads }) => {
          const expanded = needle !== '' || toggled.has(group) !== (group !== 'resolved');
          return (
            <section key={group} className="pt-4">
              <h3 className="m-0">
                <button type="button" aria-expanded={expanded} onClick={() => toggle(group)}
                  className="flex items-center gap-1 px-3 pb-1.5 typography-meta text-muted-foreground transition-colors hover:text-foreground">
                  <span>{t(GROUP_LABELS[group])}</span><span className="tabular-nums">{`· ${threads.length}`}</span>
                  <Icon name="arrow-down-s" className={cn('size-4 transition-transform', !expanded && '-rotate-90 rtl:rotate-90')} />
                </button>
              </h3>
              {expanded ? <ul className="m-0 flex list-none flex-col gap-1 p-0">{threads.map((thread) => <ThreadRow key={thread.session.id} thread={thread} onOpen={open} />)}</ul> : null}
            </section>
          );
        })}
      </ScrollableOverlay>
    </div>
  );
}
