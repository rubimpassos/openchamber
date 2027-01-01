import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { formatKnowledgeDate } from '@/components/session/project-context/knowledgeFormat';
import { formatSchedule } from '@/components/session/scheduledTaskSchedule';
import { toast } from '@/components/ui';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { Switch } from '@/components/ui/switch';
import { useMobileAppActions } from '@/apps/mobileAppContext';
import { contextWindowOwnerId } from '@/lib/contextWindow/role';
import { isVSCodeRuntime } from '@/lib/desktop';
import { useI18n } from '@/lib/i18n';
import { isMiniChatWindow } from '@/lib/miniChatWindow';
import { setScheduledTaskEnabled, type ScheduledTask } from '@/lib/scheduledTasksApi';
import { useUIStore } from '@/stores/useUIStore';
import { ReadFailed } from './ReadFailed';

const TaskRow: React.FC<{ task: ScheduledTask; projectId: string; reload: () => Promise<void> }> = ({ task, projectId, reload }) => {
  const { t } = useI18n();
  const [open, setOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const { lastRunAt } = task.state;
  const toggle = async (enabled: boolean) => {
    setSaving(true);
    try {
      await setScheduledTaskEnabled(projectId, task, enabled);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('sessions.scheduledTasks.dialog.toast.updateFailed'));
    } finally {
      await reload();
      setSaving(false);
    }
  };
  return (
    <li className="rounded-lg px-3 py-2.5" data-lead-schedule={task.id}>
      <div className="flex min-w-0 items-center gap-3">
        <button type="button" aria-expanded={open} className="min-w-0 flex-1 text-start" onClick={() => setOpen(!open)}>
          <bdi className="block truncate typography-ui-label text-foreground">{task.name}</bdi>
          <span className="block typography-meta text-muted-foreground">
            {`${formatSchedule(task.schedule, t)} · ${t('sessions.scheduledTasks.dialog.lastRun.label')}: ${lastRunAt ? formatKnowledgeDate(lastRunAt) : t('sessions.scheduledTasks.dialog.lastRun.never')}`}
          </span>
        </button>
        {task.botManaged || task.suggestedScan ? null : (
          <Switch
            checked={task.enabled}
            loading={saving}
            disabled={saving}
            aria-label={t(task.enabled ? 'sessions.scheduledTasks.dialog.taskToggle.pauseAria' : 'sessions.scheduledTasks.dialog.taskToggle.enableAria', { taskName: task.name })}
            onCheckedChange={(enabled) => void toggle(enabled)}
          />
        )}
      </div>
      {open ? <p dir="auto" className="mb-0 mt-2 max-h-80 overflow-y-auto whitespace-pre-wrap rounded-lg bg-[var(--surface-subtle)] px-3 py-2.5 typography-meta text-foreground [overflow-wrap:anywhere]">{task.execution.prompt}</p> : null}
    </li>
  );
};

export function LeadSchedules({ tasks, failed, projectId, reload, onNavigate }: {
  tasks: readonly ScheduledTask[];
  failed: boolean;
  projectId: string | null;
  reload: () => Promise<void>;
  onNavigate?: () => void;
}) {
  const { t } = useI18n();
  const mobileApp = useMobileAppActions();
  const hasPage = mobileApp !== null || !(isVSCodeRuntime() || isMiniChatWindow() || contextWindowOwnerId());
  const openAll = () => {
    onNavigate?.();
    if (mobileApp) mobileApp.openScheduledTasks();
    else useUIStore.getState().setScheduledTasksDialogOpen(true);
  };
  return (
    <ScrollableOverlay outerClassName="h-full min-h-0" className="px-2 pb-6 pt-3" disableHorizontal data-lead-schedules="">
      {failed ? <ReadFailed message={t('sessions.scheduledTasks.dialog.toast.loadFailed')} onRetry={() => void reload()} /> : null}
      {projectId === null || tasks.length === 0
        ? !failed && <p className="m-0 px-3 py-2 typography-meta text-muted-foreground">{t('sessions.scheduledTasks.dialog.empty.noTasks')}</p>
        : <ul className="m-0 flex list-none flex-col gap-1 p-0">{tasks.map((task) => <TaskRow key={task.id} task={task} projectId={projectId} reload={reload} />)}</ul>}
      {hasPage ? (
        <button type="button" className="mt-3 flex items-center gap-1.5 px-3 typography-meta text-muted-foreground transition-colors hover:text-foreground" onClick={openAll}>
          <Icon name="external-link" className="size-3.5" />{t('chat.threads.openScheduled')}
        </button>
      ) : null}
    </ScrollableOverlay>
  );
}
