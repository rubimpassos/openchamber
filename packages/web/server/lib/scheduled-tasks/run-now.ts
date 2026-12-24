import type { ScheduledTaskRunResult } from './runtime.js';
import type { ScheduledRuntimeTask } from './runtime-task-state.js';
import type { MayStart } from './start-guard.js';
import { buildTaskKey } from './task-timers.js';

export interface RunNowDependencies {
  runningTaskKeys: ReadonlySet<string>;
  queuedTaskKeys: ReadonlySet<string>;
  /** A bot task answers at the concurrency limit instead of starting beyond it. */
  atBotLimit: (projectID: string, taskID: string) => boolean;
  runTask: (projectID: string, taskID: string, reason: 'manual', scheduledFor?: number, mayStart?: MayStart, armedTask?: ScheduledRuntimeTask, restoreArchived?: boolean) => Promise<ScheduledTaskRunResult>;
}

export const createRunNow = ({ runningTaskKeys, queuedTaskKeys, atBotLimit, runTask }: RunNowDependencies) => (
  async (projectID: string, taskID: string, mayStart?: MayStart, restoreArchived = false): Promise<ScheduledTaskRunResult> => {
    const taskKey = buildTaskKey(projectID, taskID);
    if (runningTaskKeys.has(taskKey)) return { ok: false, running: true, error: 'task is already running' };
    if (queuedTaskKeys.has(taskKey)) return { ok: false, queued: true, error: 'task is already queued' };
    if (atBotLimit(projectID, taskID)) return { ok: false, queued: true, error: 'Scheduled task concurrency limit reached' };
    return runTask(projectID, taskID, 'manual', undefined, mayStart, undefined, restoreArchived);
  }
);
