import { z } from 'zod';
import { runtimeFetch } from './runtime-fetch';

export type ScheduledTaskStatus = 'idle' | 'running' | 'success' | 'error' | 'queued' | 'sent' | 'skipped' | 'failed' | 'cancelled';

const scheduledTaskSchema = z.object({
  id: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  runsOn: z.string().optional(),
  syncEnabled: z.boolean().optional(),
  targetSessionId: z.string().optional(),
  /** Absolute path of the `.agents/loops/*.md` file driving this task, when
   *  any. Present only for loop-sourced tasks; unknown to older clients. */
  loopFile: z.string().optional(),
  /** Why a repository loop whose file says `enabled: true` is paused here:
   *  never enabled on this machine (`required`), or changed since it was
   *  (`outdated`). Absent when nothing holds the loop back. */
  loopApproval: z.enum(['required', 'outdated']).optional(),
  /** The project's Suggested tasks scan. Its schedule comes from Suggested
   *  tasks' Configure; the server refuses to save, pause or delete it here. */
  suggestedScan: z.boolean().optional(),
  /** Bot-owned rows are edited through the exact bot definition. */
  botManaged: z.boolean().optional(),
  botId: z.string().min(1).optional(),
  schedule: z.object({
    kind: z.enum(['daily', 'weekly', 'once', 'cron']),
    times: z.array(z.string()).optional(),
    time: z.string().optional(),
    date: z.string().optional(),
    weekdays: z.array(z.number()).optional(),
    cron: z.string().optional(),
    timezone: z.string().optional(),
  }),
  execution: z.object({
    prompt: z.string(),
    check: z.string().optional(),
    checkOnChange: z.boolean().optional(),
    /** Absent on a task that follows the session defaults and was never pinned. */
    providerID: z.string().optional(),
    modelID: z.string().optional(),
    /** Model, thinking level and agent come from the session defaults at run time. */
    useDefaults: z.boolean().optional(),
    variant: z.string().optional(),
    agent: z.string().optional(),
    goalEnabled: z.boolean().optional(),
    goalTokenBudget: z.number().optional(),
    permissionAutoAccept: z.boolean().optional(),
    notify: z.enum(['finish', 'attention']).default('finish'),
  }),
  /** Opt into a fresh worktree for each project run. */
  runInWorktree: z.boolean().optional(),
  /** Absent means the run's worktree and branch are removed when it ends. */
  cleanupWorktree: z.boolean().optional(),
  /** Source ref, preserved while isolation is off. Absent uses the checkout's HEAD. */
  baseBranch: z.string().optional(),
  state: z.object({
    createdAt: z.number(),
    updatedAt: z.number(),
    lastRunAt: z.number().optional(),
    lastStatus: z.enum(['idle', 'running', 'success', 'error', 'queued', 'sent', 'skipped', 'failed', 'cancelled']).optional(),
    lastError: z.string().optional(),
    lastDurationMs: z.number().optional(),
    lastSessionId: z.string().optional(),
    lastRunIsolated: z.boolean().optional(),
    lastRunBranch: z.string().optional(),
    nextRunAt: z.number().optional(),
  }),
}).refine((task) => !task.botManaged || Boolean(task.botId), { message: 'A bot-managed task requires botId' });
export type ScheduledTask = z.infer<typeof scheduledTaskSchema>;
const taskListSchema = z.object({ tasks: z.array(scheduledTaskSchema) });

const parseErrorMessage = async (response: Response, fallback: string) => {
  try {
    const parsed = await response.json();
    if (parsed && typeof parsed.error === 'string' && parsed.error.trim().length > 0) {
      return parsed.error;
    }
  } catch {
    return fallback;
  }
  return fallback;
};

const ensureProjectID = (projectID: string): string => {
  const trimmed = typeof projectID === 'string' ? projectID.trim() : '';
  if (!trimmed) {
    throw new Error('projectId is required');
  }
  return trimmed;
};

export const fetchScheduledTasks = async (projectID: string): Promise<ScheduledTask[]> => {
  const safeProjectID = ensureProjectID(projectID);
  const response = await runtimeFetch(`/api/projects/${encodeURIComponent(safeProjectID)}/scheduled-tasks`);
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Failed to load scheduled tasks'));
  }
  const parsed = await response.json().catch(() => null);
  return taskListSchema.parse(parsed).tasks;
};

export type TaskCounts = Readonly<Record<string, number>>;

const taskCountsResponseSchema = z.object({ counts: z.record(z.string(), z.number()) });

export const fetchScheduledTaskCounts = async (): Promise<TaskCounts> => {
  const response = await runtimeFetch('/api/openchamber/scheduled-tasks/counts');
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Failed to count scheduled tasks'));
  }
  return taskCountsResponseSchema.parse(await response.json()).counts;
};

export const upsertScheduledTask = async (projectID: string, task: Partial<ScheduledTask>): Promise<ScheduledTask[]> => {
  const safeProjectID = ensureProjectID(projectID);
  const response = await runtimeFetch(`/api/projects/${encodeURIComponent(safeProjectID)}/scheduled-tasks`, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({ task }),
  });
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Failed to save scheduled task'));
  }
  const parsed = await response.json().catch(() => null);
  return taskListSchema.parse(parsed).tasks;
};

const ELIGIBLE_TARGETS_BATCH = 500;
const eligibleTargetsResponseSchema = z.object({
  eligible: z.array(z.object({ sessionId: z.string().min(1) })),
});

export const fetchEligibleScheduledTaskTargets = async (
  projectID: string,
  candidates: Array<{ sessionId: string; directory: string }>,
  signal?: AbortSignal,
): Promise<Set<string>> => {
  const safeProjectID = ensureProjectID(projectID);
  const eligible = new Set<string>();
  for (let start = 0; start < candidates.length; start += ELIGIBLE_TARGETS_BATCH) {
    const response = await runtimeFetch(`/api/projects/${encodeURIComponent(safeProjectID)}/scheduled-tasks/targets/eligible`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ candidates: candidates.slice(start, start + ELIGIBLE_TARGETS_BATCH) }),
      signal,
    });
    if (!response.ok) {
      throw new Error(await parseErrorMessage(response, 'Failed to resolve eligible targets'));
    }
    const parsed = eligibleTargetsResponseSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new Error('Unexpected eligible targets response');
    for (const entry of parsed.data.eligible) eligible.add(entry.sessionId);
  }
  return eligible;
};

export const deleteScheduledTask = async (projectID: string, taskID: string): Promise<ScheduledTask[]> => {
  const safeProjectID = ensureProjectID(projectID);
  const safeTaskID = ensureProjectID(taskID);
  const response = await runtimeFetch(`/api/projects/${encodeURIComponent(safeProjectID)}/scheduled-tasks/${encodeURIComponent(safeTaskID)}`, {
    method: 'DELETE',
    headers: {
      accept: 'application/json',
    },
  });
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Failed to delete scheduled task'));
  }
  const parsed = await response.json().catch(() => null);
  return taskListSchema.parse(parsed).tasks;
};

const getLoopFileEndpoint = (projectID: string, taskID: string): string => {
  const safeProjectID = ensureProjectID(projectID);
  const safeTaskID = ensureProjectID(taskID);
  return `/api/projects/${encodeURIComponent(safeProjectID)}/scheduled-tasks/${encodeURIComponent(safeTaskID)}/loop-file`;
};

const setLoopScheduledTaskEnabled = async (projectID: string, taskID: string, enabled: boolean): Promise<void> => {
  const response = await runtimeFetch(getLoopFileEndpoint(projectID, taskID), {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ enabled }),
  });
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Failed to update loop task'));
  }
};

export const setScheduledTaskEnabled = async (projectID: string, task: ScheduledTask, enabled: boolean): Promise<void> => {
  const current = (await fetchScheduledTasks(projectID)).find(({ id }) => id === task.id);
  if (!current) throw new Error(`Scheduled task not found: ${task.name}`);
  if (current.loopFile) await setLoopScheduledTaskEnabled(projectID, current.id, enabled);
  else await upsertScheduledTask(projectID, { ...current, enabled });
};

export const deleteScheduledTaskLoopFile = async (projectID: string, taskID: string): Promise<void> => {
  const response = await runtimeFetch(getLoopFileEndpoint(projectID, taskID), {
    method: 'DELETE',
    headers: { accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Failed to delete loop file'));
  }
};

export const syncScheduledTaskLoops = async (projectID: string): Promise<void> => {
  await fetchScheduledTasks(projectID);
};

const RunNowResponseSchema = z.object({
  sessionId: z.string().min(1).optional().catch(undefined),
  directory: z.string().min(1).optional().catch(undefined),
  persistError: z.string().trim().min(1).optional().catch(undefined),
  skipped: z.string().trim().min(1).optional().catch(undefined),
});

const BusyResponseSchema = z.object({ busy: z.enum(['running', 'queued']) });

export class ScheduledTaskBusyError extends Error {
  constructor(readonly busy: 'running' | 'queued', message: string) {
    super(message);
    this.name = 'ScheduledTaskBusyError';
  }
}

export const runScheduledTaskNow = async (
  projectID: string,
  taskID: string,
): Promise<{ sessionId?: string; directory?: string; persistError?: string; skipped?: string }> => {
  const safeProjectID = ensureProjectID(projectID);
  const safeTaskID = ensureProjectID(taskID);
  const response = await runtimeFetch(`/api/projects/${encodeURIComponent(safeProjectID)}/scheduled-tasks/${encodeURIComponent(safeTaskID)}/run`, {
    method: 'POST',
    headers: {
      accept: 'application/json',
    },
  });
  if (response.status === 409) {
    const body = await response.json().catch(() => null);
    const busy = BusyResponseSchema.safeParse(body);
    if (busy.success) throw new ScheduledTaskBusyError(busy.data.busy, 'Scheduled task is already running');
    const refusal = z.object({ error: z.string().min(1) }).safeParse(body);
    throw new Error(refusal.success ? refusal.data.error : 'Failed to run scheduled task');
  }
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Failed to run scheduled task'));
  }
  const parsed = RunNowResponseSchema.safeParse(await response.json().catch(() => null));
  return parsed.success ? parsed.data : {};
};
