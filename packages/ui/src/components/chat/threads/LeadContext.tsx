import React from 'react';

import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { formatKnowledgeDate } from '@/components/session/project-context/knowledgeFormat';
import { toast } from '@/components/ui';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { useMobileAppActions } from '@/apps/mobileAppContext';
import { useLeadKnowledge } from '@/hooks/useLeadProject';
import { openSessionInOwner } from '@/lib/contextWindow/panel';
import { contextWindowOwnerId } from '@/lib/contextWindow/role';
import { isVSCodeRuntime } from '@/lib/desktop';
import { useI18n } from '@/lib/i18n';
import { isMiniChatWindow } from '@/lib/miniChatWindow';
import { MobileWorkspaceContext, openMobileWorkspace } from '@/lib/mobileWorkspaceTabs';
import type { Session } from '@/lib/opencode/model';
import { resolveProjectContextId, type ProjectRef } from '@/lib/projectContextApi';
import { requestMessageFocus } from '@/lib/router/messageFocus';
import { cn } from '@/lib/utils';
import { useProjectContextStore } from '@/stores/useProjectContextStore';
import { useUIStore } from '@/stores/useUIStore';
import { LeadBrief } from '../column/LeadBrief';
import { useOpenChildSession } from '../work-status/useOpenChildSession';
import { ReadFailed } from './ReadFailed';
import { contextDocuments, type ContextDocument } from './contextDocuments';

const KINDS = {
  note: { icon: 'sticky-note', label: 'chat.threads.document.note' },
  plan: { icon: 'file-text', label: 'chat.threads.document.plan' },
  page: { icon: 'pages', label: 'chat.threads.document.page' },
} as const satisfies Record<ContextDocument['kind'], { icon: IconName; label: string }>;

const DocumentRow: React.FC<{ document: ContextDocument; onOpen?: () => void; onOrigin?: () => void }> = ({ document, onOpen, onOrigin }) => {
  const { t } = useI18n();
  const { icon, label } = KINDS[document.kind];
  const title = <bdi className="block truncate">{document.title || t(label)}</bdi>;
  return (
    <li className="relative flex min-w-0 items-center gap-3 rounded-lg px-3 py-2.5 transition-colors hover:bg-interactive-hover" data-context-document={document.kind}>
      <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-md border border-edge bg-background text-muted-foreground"><Icon name={icon} className="size-4" /></span>
      <div className="min-w-0 flex-1">
        {onOpen ? (
          <button type="button" className="block w-full text-start typography-ui-label text-foreground after:absolute after:inset-0 [.mobile-pointer_&]:-my-1.5" onClick={onOpen}>{title}</button>
        ) : <div className="typography-ui-label text-foreground">{title}</div>}
        <div className="flex min-w-0 items-center gap-1 typography-meta text-muted-foreground">
          <span className="shrink-0">{`${t(label)} ·`}</span>
          <button type="button" disabled={!onOrigin} className="relative z-10 flex min-w-0 items-center gap-1 enabled:hover:text-foreground enabled:hover:underline [.mobile-pointer_&]:-my-1.5" onClick={onOrigin}>
            <Icon name="chat-3" className="size-3.5 shrink-0" />
            <bdi className="truncate">{document.session.title || t('chat.workStatus.subagent.untitled')}</bdi>
          </button>
        </div>
      </div>
      <span className="shrink-0 typography-meta tabular-nums text-muted-foreground">{formatKnowledgeDate(document.at)}</span>
    </li>
  );
};

type Props = { leadId: string; directory: string; project: ProjectRef | null; sessions: readonly Session[]; onNavigate?: () => void };

export function LeadContext({ leadId, directory, project, sessions, onNavigate }: Props) {
  const { t } = useI18n();
  const { notes, plans, error, sharedPlansError, loaded } = useLeadKnowledge(project);
  const failed = !project || Boolean(error || sharedPlansError);
  const opensName = (document: ContextDocument) => document.kind === 'page' || (project !== null && !standalone);
  const opensOrigin = ({ session, messageId }: ContextDocument) => session.id !== leadId || Boolean(messageId || onNavigate || contextWindowOwnerId());
  const documents = React.useMemo(() => contextDocuments(sessions, notes, plans), [notes, plans, sessions]);
  const [briefOpen, setBriefOpen] = React.useState(false);
  const openChild = useOpenChildSession(directory);
  const workspace = React.useContext(MobileWorkspaceContext);
  const mobileApp = useMobileAppActions();
  const phone = useUIStore((state) => state.isMobile);
  const standalone = workspace === undefined && (phone || isVSCodeRuntime() || isMiniChatWindow());

  const openOrigin = ({ session, messageId }: ContextDocument) => {
    onNavigate?.();
    const opening = session.id === leadId ? openSessionInOwner(leadId, messageId) : null;
    if (opening) return void opening.catch((error) => toast.error(error instanceof Error ? error.message : String(error)));
    if (session.id !== leadId) openChild(session.id, session.title, session.directory);
    if (messageId) requestMessageFocus(session.id, messageId, true);
  };
  const open = (document: ContextDocument) => {
    if (document.kind === 'page' || !project) return openOrigin(document);
    const ui = useUIStore.getState();
    const contextId = resolveProjectContextId(project);
    if (document.kind === 'plan') {
      if (mobileApp) mobileApp.openPlan({ id: document.id, title: document.title, projectRef: project });
      else ui.openProjectKnowledgePlan(directory, contextId, document.id);
      return;
    }
    if (workspace === undefined) ui.openContextPanelTab(directory, { mode: 'notes' });
    else openMobileWorkspace({ tab: 'notes' });
    ui.requestProjectKnowledgeNote(contextId, document.id);
  };

  return (
    <ScrollableOverlay outerClassName="h-full min-h-0" className="px-2 pb-6 pt-3" disableHorizontal data-lead-context="">
      <section className="mx-1 overflow-hidden rounded-xl bg-[var(--surface-subtle)] px-3 pt-3">
        <div className="rounded-t-lg border border-b-0 border-edge bg-background px-3 pt-2.5">
          <button type="button" aria-expanded={briefOpen} className="flex w-full items-center gap-1 text-start typography-ui-label font-medium text-foreground" onClick={() => setBriefOpen(!briefOpen)}>
            {t('lead.brief')}
            <Icon name="arrow-down-s" className={cn('size-4 text-muted-foreground transition-transform', !briefOpen && '-rotate-90 rtl:rotate-90')} />
          </button>
          <div className={cn('pt-1 typography-meta text-muted-foreground', briefOpen ? 'pb-3' : 'max-h-14 overflow-clip')}><LeadBrief sessionId={leadId} directory={directory} /></div>
        </div>
      </section>
      <section className="pt-5">
        <h3 className="m-0 px-3 pb-1.5 typography-meta font-normal text-muted-foreground">{t('chat.threads.documents')}{documents.length > 0 ? <span className="tabular-nums">{` · ${documents.length}`}</span> : null}</h3>
        {failed ? <ReadFailed message={t('chat.threads.documentsFailed')} onRetry={project ? () => void useProjectContextStore.getState().load(project, { force: true }) : undefined} /> : null}
        {documents.length === 0 ? !failed && loaded && <p className="m-0 px-3 py-2 typography-meta text-muted-foreground">{t('chat.threads.noDocuments')}</p> : (
          <ul className="m-0 flex list-none flex-col p-0">
            {documents.map((document) => <DocumentRow key={`${document.kind}:${document.id}`} document={document} onOpen={opensName(document) ? () => open(document) : undefined} onOrigin={opensOrigin(document) ? () => openOrigin(document) : undefined} />)}
          </ul>
        )}
      </section>
    </ScrollableOverlay>
  );
}
