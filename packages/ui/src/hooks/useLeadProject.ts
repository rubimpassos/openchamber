import React from 'react';

import { isVSCodeRuntime } from '@/lib/desktop';
import { subscribeOpenchamberEvents } from '@/lib/openchamberEvents';
import { resolveProjectContextId, type ProjectRef } from '@/lib/projectContextApi';
import { observeProjectContext } from '@/lib/projectContextSync';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { fetchScheduledTasks, type ScheduledTask } from '@/lib/scheduledTasksApi';
import { EMPTY_PROJECT_CONTEXT_ENTRY, useProjectContextStore, type ProjectContextEntry } from '@/stores/useProjectContextStore';

export function useLeadKnowledge(project: ProjectRef | null): ProjectContextEntry {
  const contextId = project ? resolveProjectContextId(project) : null;
  const entry = useProjectContextStore((state) => (contextId ? state.entries[contextId] : undefined));
  React.useEffect(() => (project ? observeProjectContext(project) : undefined), [project]);
  return entry ?? EMPTY_PROJECT_CONTEXT_ENTRY;
}

type Loaded = { projectId: string; tasks: readonly ScheduledTask[]; failed: boolean };
const NO_TASKS: readonly ScheduledTask[] = [];

export function useProjectSchedules(projectId: string | null, active: boolean, revision: number) {
  const [loaded, setLoaded] = React.useState<Loaded | null>(null);
  const latest = React.useRef(0);
  const reload = React.useCallback(async () => {
    if (!projectId || isVSCodeRuntime()) return;
    const request = ++latest.current;
    const runtimeKey = getRuntimeKey();
    const settle = (next: (known: Loaded | null) => Loaded) => {
      if (request === latest.current && runtimeKey === getRuntimeKey()) setLoaded(next);
    };
    try {
      const tasks = await fetchScheduledTasks(projectId);
      settle(() => ({ projectId, tasks, failed: false }));
    } catch (error) {
      console.warn('[lead] could not read the scheduled tasks:', error);
      settle((known) => ({ projectId, tasks: known?.projectId === projectId ? known.tasks : NO_TASKS, failed: true }));
    }
  }, [projectId]);
  React.useEffect(() => {
    if (!active) return undefined;
    void reload();
    return subscribeOpenchamberEvents((event) => {
      if (event.type === 'event-stream-ready' || (event.type === 'scheduled-task-ran' && event.projectId === projectId)) void reload();
    });
  }, [active, projectId, reload, revision]);
  const current = loaded?.projectId === projectId ? loaded : null;
  return { tasks: current?.tasks ?? NO_TASKS, failed: current?.failed ?? false, reload };
}
