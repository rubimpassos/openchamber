import { OpenCode, isCommandNotFoundError } from '@opencode/client';
import { randomUUID } from 'node:crypto';
import { DateTime } from '../shared/luxon.js';
import { TASK_DUE_SLACK_MS, computeNextRunAt as computeProjectNextRunAt, imminentFutureRunAt, unstartedRunAt } from './next-run.js';
import type { ScheduleInput } from './next-run.js';
import { expandSnippets } from '../snippets/snippets.js';
import { buildGoalIntroText, createSessionGoal } from '../session-goal/create.js';
import { createFolderWait } from './folder-wait.js';
import { createOnceDelivery } from './once-delivery.js';
import { readProjectLoops } from './loops.js';
import { assertOpenCodeApiResponse } from '../opencode/prompt-response.js';
import { createExistingSessionTasks } from './existing-session.js';
import { setTimeout as delay } from 'node:timers/promises';
import { stat } from 'node:fs/promises';
import { readProcessInstance as readProcessInstanceDefault } from './process-instance.js';
import { AUTO_MODEL_REF, isAutoModel } from '../routing/defaults.js';
import { controlErrorFields } from '../openchamber-control/error.js';
import type { ExistingSessionDependencies, ExistingSessionTaskRunEvent } from './existing-session.js';
import type { ScheduledTask, ScheduledTaskInput, ScheduledTaskStatePatch, ScheduledTaskStore, ScheduledTaskConfig, ScheduledWorktreeCleanup, ScheduledTaskStateResult } from '../projects/contracts.js';
import type { ScheduledWorktree, ScheduledWorktreeBridge, RemoveScheduledWorktreeInput } from './worktree-bridge.js';
import { assertAgentAvailable, readModelCatalog, resolveRunSelection, type resolveSessionDefaults } from './session-defaults.js';
import type { createRoutingRuntime } from '../routing/runtime.js';
import type { SessionMetadata } from '../openchamber-sessions/session-metadata-store.js';
import { isString } from '../shared/object-guards.js';
import type { createPermissionAutoAcceptRuntime } from '../permission-auto-accept/runtime.js';
import type { BotScheduledTask } from '../bots/owner-config.js';
import { isProjectTask, patchTaskState, persistedNextRunAt, type ScheduledRuntimeTask } from './runtime-task-state.js';
import { TaskCheckSkipped, createNewSessionCheck, withCheckContext } from './run-check.js';
import { assertMayStart, type MayStart } from './start-guard.js';
import { createSessionRunWait } from './session-run-wait.js';
export type { ScheduledRuntimeTask } from './runtime-task-state.js';
import { createRunningTaskRecovery } from './running-recovery.js';

// A Bot task's schedule is parsed by its own schema; the next run reads it the
// same way as a project task's.
const botScheduleInput = (schedule: BotScheduledTask['schedule']): ScheduleInput => {
  const timezone = schedule.timezone === undefined ? {} : { timezone: schedule.timezone };
  if (schedule.kind === 'cron') return { kind: 'cron', cron: schedule.cron, ...timezone };
  if (schedule.kind === 'once') return { kind: 'once', date: schedule.date, time: schedule.time, ...timezone };
  const times = {
    ...(schedule.times === undefined ? {} : { times: schedule.times }),
    ...(schedule.time === undefined ? {} : { time: schedule.time }),
    ...timezone,
  };
  if (schedule.kind === 'daily') return { kind: 'daily', ...times };
  return { kind: 'weekly', ...times, ...(schedule.weekdays === undefined ? {} : { weekdays: schedule.weekdays }) };
};

export const computeNextRunAt = (task: ScheduledRuntimeTask | null | undefined, nowMs = Date.now()) => computeProjectNextRunAt(
  !task || isProjectTask(task) ? task : { enabled: task.enabled, schedule: botScheduleInput(task.schedule) },
  nowMs,
);

const sameSchedule = (a: ScheduledRuntimeTask, b: ScheduledRuntimeTask) => JSON.stringify(a.schedule) === JSON.stringify(b.schedule);

interface ProjectScheduledTasksDependencies extends Omit<ExistingSessionDependencies, 'createClient' | 'messageQueueRuntime' | 'projectConfigRuntime'> {
  projectConfigRuntime: ScheduledTaskStore;
  messageQueueRuntime?: ExistingSessionDependencies['messageQueueRuntime'] | undefined;
  buildOpenCodeUrl: (route: string, query: string) => string | URL;
  getOpenCodeAuthHeaders: () => Record<string, string>;
  emitTaskRunEvent?: (event: ScheduledTaskRunEvent) => void;
  setSessionAutoAccept?: ReturnType<typeof createPermissionAutoAcceptRuntime>['setSessionMode'] | null;
  sessionKnowledgeRuntime?: { sync: (sessionID: string, directory: string, prompt: string) => Promise<boolean> } | null;
  persistSessionGoal?: Parameters<typeof createSessionGoal>[0]['persistSessionGoal'];
  readSessionDefaults?: ((projectID: string, catalog: Awaited<ReturnType<typeof readModelCatalog>>) => Promise<ReturnType<typeof resolveSessionDefaults> | null>) | null;
  resolveAutoSelection?: ReturnType<typeof createRoutingRuntime>['resolveAutoSelection'] | null;
  readSessionMetadata: (sessionID: string, options: { signal: AbortSignal }) => Promise<SessionMetadata | null | undefined>;
  readProcessInstance?: typeof readProcessInstanceDefault;
  readWorktreeIdentity?: (directory: string) => Promise<string | null>;
  cleanupPause?: (signal: AbortSignal) => Promise<void>;
  createTaskWorktree?: ScheduledWorktreeBridge['create'];
  removeTaskWorktree?: ScheduledWorktreeBridge['remove'] | null;
  isGitRepository?: ScheduledWorktreeBridge['isGitRepository'] | null;
  isFolderUnreachable?: (directory: string) => Promise<boolean>;
  folderRecheckMs?: number;
  sendRetry?: { maxAttempts?: number; delayMs?: (attempts: number) => number; leaseMs?: number };
  logger?: Pick<Console, 'warn' | 'info'>;
  maxGlobalConcurrency?: number;
  maxProjectConcurrency?: number;
  maxRunDurationMs?: number;
  mode?: 'all' | 'exclude-bots';
  runBot?: ((projectID: string, botId: string, occurrence: string) => Promise<{ items: readonly unknown[]; skipped: boolean }>) | null;
  runSuggestedScan?: ((projectID: string, reason: RunReason) => Promise<{ sessionID?: string | null; directory?: string | null; skipped?: boolean }>) | null;
}

interface BotScheduledTasksDependencies extends Pick<ProjectScheduledTasksDependencies,
  'listProjects' | 'runBot' | 'logger' | 'maxGlobalConcurrency' | 'maxProjectConcurrency' | 'maxRunDurationMs'> {
  readonly mode: 'bots-only';
  readonly projectConfigRuntime: Pick<ScheduledTaskStore<BotScheduledTask>,
    'listScheduledTasks' | 'updateScheduledTaskState' | 'updateScheduledTaskStateIf' | 'upsertScheduledTask'>;
}

export type ScheduledTasksDependencies = ProjectScheduledTasksDependencies | BotScheduledTasksDependencies;

export interface ScheduledTaskRunEvent extends ExistingSessionTaskRunEvent {
  isolated?: boolean;
  branch?: string | null;
  directory?: string;
  taskName?: string;
  error?: string | undefined;
}

interface RunContext {
  client: ReturnType<typeof OpenCode.make>;
  projectPath: string;
  task: ScheduledTask;
}

interface RunIsolation {
  directory: string;
  branch: string | null;
}

interface DispatchResult {
  sessionID?: string | undefined;
  skipped?: boolean | undefined;
  directory: string;
  durationMs: number;
  reason: RunReason;
  startedAt: number;
  finishedAt: number;
  isolation?: RunIsolation;
}

export interface ScheduledTaskRunResult<Task = ScheduledRuntimeTask> {
  ok: boolean;
  skipped?: boolean;
  running?: boolean;
  queued?: boolean;
  error?: unknown;
  statusCode?: unknown;
  status?: 'sent' | 'error' | 'skipped';
  task?: Task | null;
  sessionID?: string | undefined;
  directory?: string | undefined;
  persistError?: string;
  reason?: string;
  isolation?: RunIsolation;
}

type RunReason = 'manual' | 'scheduled';
type Mutable<Value> = { -readonly [Key in keyof Value]: Value[Key] };
type ScheduledSessionInput = Mutable<NonNullable<Parameters<ReturnType<typeof OpenCode.make>['session']['create']>[0]>>;
type ScheduledSessionModel = Mutable<NonNullable<ScheduledSessionInput['model']>>;
const isFiniteNumber = (value: unknown): value is number => Number.isFinite(value);

const DEFAULT_GLOBAL_CONCURRENCY = 4;
const DEFAULT_PROJECT_CONCURRENCY = 2;
const DEFAULT_MAX_RUN_MS = 30 * 60 * 1000;
const JITTER_MAX_MS = 2_000;
const TASK_TITLE_MAX_LENGTH = 120;
const WALL_CLOCK_CHECK_MS = 60_000;
const readDirectoryIdentity = async (directory: string) => {
  try {
    const info = await stat(directory, { bigint: true });
    return info.isDirectory() ? `${info.dev}:${info.ino}` : null;
  } catch (error) {
    if (controlErrorFields(error)?.code === 'ENOENT' || controlErrorFields(error)?.code === 'ENOTDIR') return null;
    throw error;
  }
};

const buildTaskKey = (projectID: string, taskID: string) => `${projectID}:${taskID}`;

const safeErrorMessage = (cause: unknown, maxLength = 2_000) => {
  const raw = cause instanceof Error
    ? (cause.message || String(cause))
    : String(cause ?? 'Unknown error');
  const trimmed = raw.trim();
  if (!trimmed) {
    return 'Unknown error';
  }
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
};

export const parseScheduledCommandPrompt = (prompt: string | undefined) => {
  if (!isString(prompt)) {
    return null;
  }

  const trimmed = prompt.trim();
  if (!trimmed.startsWith('/')) {
    return null;
  }

  const commandToken = trimmed.match(/^\/(\S+)/);
  const commandName = commandToken?.[1];
  if (!commandName) {
    return null;
  }

  return {
    command: commandName,
    arguments: trimmed.slice(commandToken[0].length).replace(/^[ \t]*(?:\r?\n)?/, ''),
  };
};

export const formatScheduledSessionTitle = (task: { name?: string; schedule?: { timezone?: string | undefined } } | null | undefined, nowMs = Date.now()) => {
  const timezone = isString(task?.schedule?.timezone) && task.schedule.timezone.trim().length > 0
    ? task.schedule.timezone.trim()
    : DateTime.local().zoneName;
  const stamp = DateTime.fromMillis(nowMs, { zone: timezone }).toFormat('yyyy-LL-dd HH:mm');
  const taskName = isString(task?.name) && task.name.trim().length > 0
    ? task.name.trim()
    : 'Scheduled task';
  const suffix = ` ${stamp}`;
  const maxTaskNameLength = Math.max(1, TASK_TITLE_MAX_LENGTH - suffix.length);
  const trimmedName = taskName.length > maxTaskNameLength
    ? taskName.slice(0, maxTaskNameLength)
    : taskName;
  return `${trimmedName}${suffix}`;
};

const buildScheduledTasksRuntime = (deps: ScheduledTasksDependencies) => {
  const {
    projectConfigRuntime,
    listProjects,
    runBot = null,
    mode = 'all',
    logger = console,
    maxGlobalConcurrency = DEFAULT_GLOBAL_CONCURRENCY,
    maxProjectConcurrency = DEFAULT_PROJECT_CONCURRENCY,
    maxRunDurationMs = DEFAULT_MAX_RUN_MS,
  } = deps;
  const {
    waitForOpenCodeReady,
    emitTaskRunEvent,
    setSessionAutoAccept,
    sessionKnowledgeRuntime = null,
    persistSessionGoal = null,
    chatsScope = null,
    readSessionDefaults = null,
    resolveAutoSelection = null,
    readProcessInstance = readProcessInstanceDefault,
    readWorktreeIdentity = readDirectoryIdentity,
    cleanupPause = (signal: AbortSignal) => delay(5_000, undefined, { signal, ref: false }),
    createTaskWorktree = null,
    removeTaskWorktree = null,
    isGitRepository = null,
    messageQueueRuntime,
    resolvePrimaryWorktreeRoot,
    isSessionArchived,
    runSuggestedScan = null,
    runCheckCommand = null,
  } = deps.mode === 'bots-only' ? {} : deps;
  if (!['all', 'bots-only', 'exclude-bots'].includes(mode)) throw new Error('Invalid scheduled task runtime mode');
  const acceptsTask = (task: ScheduledRuntimeTask) => {
    const botOwned = Boolean(task?.botId || task?.botManaged);
    if (mode === 'exclude-bots') return !botOwned;
    if (mode === 'bots-only') return Boolean(task?.botId) && !task.suggestedScan && !task.loopFile;
    return true;
  };

  const projectExecution = () => {
    if (deps.mode === 'bots-only') throw new Error('Project task execution is unavailable in the bot scheduler');
    return deps;
  };
  const openCodeOrigin = () => new URL(projectExecution().buildOpenCodeUrl('/api/info', '')).origin;
  const createScopedClient = (directory: string) => {
    const baseUrl = openCodeOrigin();
    const headers = { ...projectExecution().getOpenCodeAuthHeaders() };
    if (directory) headers['x-opencode-directory'] = encodeURIComponent(directory);
    return OpenCode.make({
      baseUrl,
      headers,
      fetch: async (...args) => {
        const response = await fetch(...args);
        assertOpenCodeApiResponse(response);
        return response;
      },
    });
  };

  const assertLoopCheckApproved = async (projectID: string, task: ScheduledTask) => {
    if (!task.loopFile || !task.execution.check) return;
    if (await projectExecution().projectConfigRuntime.isLoopCheckApproved?.(projectID, task.loopFile, task.execution.check)) return;
    throw new Error('Approve this loop on this machine before its check can run');
  };

  let existingSessionTasks: ReturnType<typeof createExistingSessionTasks> | null = null;
  if (deps.mode !== 'bots-only' && messageQueueRuntime) {
    const existingDependencies: ExistingSessionDependencies = {
      projectConfigRuntime: deps.projectConfigRuntime, messageQueueRuntime,
      createClient: createScopedClient, listProjects, chatsScope, isTrustedDirectory: deps.isTrustedDirectory,
    };
    if (resolvePrimaryWorktreeRoot !== undefined) existingDependencies.resolvePrimaryWorktreeRoot = resolvePrimaryWorktreeRoot;
    if (isSessionArchived !== undefined) existingDependencies.isSessionArchived = isSessionArchived;
    if (waitForOpenCodeReady !== undefined) existingDependencies.waitForOpenCodeReady = waitForOpenCodeReady;
    if (emitTaskRunEvent !== undefined) existingDependencies.emitTaskRunEvent = emitTaskRunEvent;
    existingDependencies.runCheckCommand = runCheckCommand;
    existingDependencies.assertCheckAllowed = assertLoopCheckApproved;
    existingSessionTasks = createExistingSessionTasks(existingDependencies);
  }

  let started = false;
  const pendingCleanups = new Map<string, AbortController>();
  const tasksByProject = new Map<string, Map<string, ScheduledRuntimeTask>>();
  const projectPathByID = new Map<string, string>();
  const timersByTaskKey = new Map<string, ReturnType<typeof setTimeout>>();
  const queuedTaskKeys = new Set<string>();
  const runningTaskKeys = new Set<string>();
  const runningCountByProject = new Map<string, number>();
  let runningGlobalCount = 0;
  const queue: { projectID: string; taskID: string; reason: RunReason; scheduledFor?: number }[] = [];

  const clearTimerForKey = (taskKey: string) => {
    const timer = timersByTaskKey.get(taskKey);
    if (timer) {
      clearTimeout(timer);
      timersByTaskKey.delete(taskKey);
    }
  };

  const clearProjectTimers = (projectID: string) => {
    const tasks = tasksByProject.get(projectID);
    if (!tasks) {
      return;
    }
    for (const task of tasks.values()) {
      clearTimerForKey(buildTaskKey(projectID, task.id));
      queuedTaskKeys.delete(buildTaskKey(projectID, task.id));
    }
  };

  const setProjectTasks = (projectID: string, tasks: ScheduledRuntimeTask[]) => {
    clearProjectTimers(projectID);
    const taskMap = new Map<string, ScheduledRuntimeTask>();
    for (const task of tasks) {
      taskMap.set(task.id, task);
    }
    tasksByProject.set(projectID, taskMap);
  };

  const scheduleTask = (projectID: string, taskID: string, nextRunAt: number | null | undefined) => {
    const taskKey = buildTaskKey(projectID, taskID);
    clearTimerForKey(taskKey);

    if (!started) {
      return;
    }

    if (!isFiniteNumber(nextRunAt) || nextRunAt <= 0) {
      return;
    }

    const delayBase = Math.max(0, Math.round(nextRunAt - Date.now()));
    const jitter = delayBase === 0 ? 0 : Math.floor(Math.random() * (JITTER_MAX_MS + 1));
    const delay = delayBase + jitter;
    const boundedDelay = Math.min(delay, WALL_CLOCK_CHECK_MS);

    const timer = setTimeout(async () => {
      if (delay > WALL_CLOCK_CHECK_MS) {
        scheduleTask(projectID, taskID, nextRunAt);
        return;
      }

      clearTimerForKey(taskKey);
      const taskMap = tasksByProject.get(projectID);
      const task = taskMap?.get(taskID);
      if (!task || !task.enabled) {
        return;
      }
      queueTaskRun(projectID, taskID, 'scheduled', nextRunAt);
      pumpQueue();
    }, boundedDelay);

    timersByTaskKey.set(taskKey, timer);
  };

  const updateInMemoryTask = (projectID: string, nextTask: ScheduledRuntimeTask | null) => {
    if (!nextTask) {
      return;
    }
    const taskMap = tasksByProject.get(projectID);
    if (!taskMap) {
      return;
    }
    if (!acceptsTask(nextTask)) {
      const key = buildTaskKey(projectID, nextTask.id);
      clearTimerForKey(key);
      queuedTaskKeys.delete(key);
      taskMap.delete(nextTask.id);
      return;
    }
    taskMap.set(nextTask.id, nextTask);
  };

  // Folder waits and one-time delivery retries belong to project tasks; the
  // bot scheduler has neither.
  const projectScheduling = deps.mode === 'bots-only' ? null : (() => {
    const store = deps.projectConfigRuntime;
    const projectTaskOf = (projectID: string, taskID: string) => {
      const task = tasksByProject.get(projectID)?.get(taskID);
      return task && isProjectTask(task) ? task : undefined;
    };
    const folderWait = createFolderWait({
      store,
      dueMsOf: (task) => computeNextRunAt(task, 0),
      folderOf: async (projectID) => (isChatsScope(projectID) ? null : ensureProjectPath(projectID)),
      isUnreachable: deps.isFolderUnreachable,
      recheckMs: deps.folderRecheckMs,
    });

    const onceDelivery = createOnceDelivery({
      store, dueMsOf: (task) => computeNextRunAt(task, 0), ...deps.sendRetry,
      taskOf: projectTaskOf,
      arm: (projectID, taskID, delayMs, fire) => { if (started) { clearTimerForKey(buildTaskKey(projectID, taskID)); timersByTaskKey.set(buildTaskKey(projectID, taskID), setTimeout(fire, delayMs)); } },
      disarm: (projectID, taskID) => clearTimerForKey(buildTaskKey(projectID, taskID)),
      run: (projectID, taskID, due) => { queueTaskRun(projectID, taskID, 'scheduled', due); pumpQueue(); },
      remember: updateInMemoryTask, cancelQueued: (projectID, taskID) => existingSessionTasks?.cancel(projectID, taskID),
      emitQueued: (projectID, taskID) => emitTaskRunEvent?.({ projectID, taskID, ranAt: Date.now(), status: 'queued' }),
      warn: (message, details) => logger.warn?.(message, details),
    });
    return { folderWait, onceDelivery };
  })();
  const scheduling = () => {
    if (!projectScheduling) throw new Error('Project task scheduling is unavailable in the bot scheduler');
    return projectScheduling;
  };

  const runningRecovery = deps.mode === 'bots-only' ? null : createRunningTaskRecovery({
    store: deps.projectConfigRuntime, readProcessInstance, maxRunDurationMs, logger,
    isRunningLocally: (projectID, taskID) => runningTaskKeys.has(buildTaskKey(projectID, taskID)),
    remember: updateInMemoryTask,
  });

  const nextRunFor = (task: ScheduledRuntimeTask, wasArmed: boolean, nowMs: number) => {
    if (!projectScheduling || !isProjectTask(task)) return { nextRunAt: computeNextRunAt(task, nowMs), stalePatch: {} };
    const { folderWait, onceDelivery } = projectScheduling;
    const nextRunAt = onceDelivery.pendingFor(task) !== null ? task.state.nextRunAt
      : (wasArmed ? unstartedRunAt(task, nowMs) : null) ?? imminentFutureRunAt(task, nowMs) ?? computeNextRunAt(task, nowMs);
    return { nextRunAt, stalePatch: { ...folderWait.staleWaitPatch(task), ...onceDelivery.staleRetryPatch(task) } };
  };

  const makeSyncTaskSchedule = <Task extends ScheduledRuntimeTask>(
    config: Pick<ScheduledTaskConfig<Task>, 'updateScheduledTaskState' | 'updateScheduledTaskStateIf'>,
    reconcile: (projectID: string, task: Task, nowMs: number, owners: Map<number, Promise<string | null>>) => Promise<Task>,
  ) => async (projectID: string, task: Task, wasArmed: boolean, nowMs: number, owners: Map<number, Promise<string | null>>): Promise<Task> => {
    const currentTask = await reconcile(projectID, task, nowMs, owners);
    const { nextRunAt, stalePatch } = nextRunFor(currentTask, wasArmed, nowMs);
    const statePatch = {
      ...stalePatch,
      nextRunAt: Number.isFinite(nextRunAt) ? nextRunAt : undefined,
      updatedAt: nowMs,
    };
    const result = mode !== 'all'
      ? await config.updateScheduledTaskStateIf(projectID, currentTask.id,
        (candidate) => acceptsTask(candidate) && candidate.botId === currentTask.botId, statePatch)
      : await config.updateScheduledTaskState(projectID, currentTask.id, statePatch);
    if (result.task) {
      updateInMemoryTask(projectID, result.task);
      const projectTask = isProjectTask(result.task) ? result.task : null;
      const waitingFor = projectTask && projectScheduling ? projectScheduling.folderWait.pendingFor(projectTask) : null;
      if (waitingFor !== null) armFolderWait(projectID, task.id, waitingFor, 0);
      else if (!(projectTask && projectScheduling?.onceDelivery.resume(projectID, projectTask))
        && acceptsTask(result.task) && result.task.enabled && isFiniteNumber(result.task.state?.nextRunAt)) {
        scheduleTask(projectID, result.task.id, result.task.state.nextRunAt);
      }
      return isProjectTask(task) && task.loopApproval && isProjectTask(result.task)
        ? { ...result.task, loopApproval: task.loopApproval } : result.task;
    }
    return currentTask;
  };

  const isChatsScope = (projectID: string) => Boolean(chatsScope) && projectID === chatsScope?.id;

  const listScopes = async () => {
    const projects = await listProjects();
    if (!chatsScope || projects.some((project) => project?.id === chatsScope.id)) {
      return projects;
    }
    return [...projects, { id: chatsScope.id, path: chatsScope.root }];
  };

  const ensureProjectPath = async (projectID: string) => {
    if (projectPathByID.has(projectID)) {
      return projectPathByID.get(projectID) || null;
    }

    try {
      const projects = await listScopes();
      const project = projects.find((item) => item?.id === projectID && item?.path);
      if (project?.path) {
        projectPathByID.set(projectID, project.path);
        return project.path;
      }
    } catch {
      void undefined;
    }

    return null;
  };

  const makeSyncProject = <Task extends ScheduledRuntimeTask>(
    load: (projectID: string, projectPath: string | null) => Promise<Task[]>,
    syncTaskSchedule: (projectID: string, task: Task, wasArmed: boolean, nowMs: number, owners: Map<number, Promise<string | null>>) => Promise<Task>,
  ) => async (projectID: string, owners = new Map<number, Promise<string | null>>()): Promise<Task[]> => {
    await ensureProjectPath(projectID);
    const projectPath = projectPathByID.get(projectID) || null;
    const tasks = (await load(projectID, projectPath)).filter(acceptsTask);
    const loadedAt = Date.now();
    const previousTasks = tasksByProject.get(projectID);
    const armed = new Set(tasks.filter((task) => timersByTaskKey.has(buildTaskKey(projectID, task.id))
      && previousTasks?.get(task.id)?.state?.nextRunAt === task.state?.nextRunAt).map((task) => task.id));
    setProjectTasks(projectID, tasks);
    const syncedTasks: Task[] = [];
    for (const task of tasks) syncedTasks.push(await syncTaskSchedule(projectID, task, armed.has(task.id), loadedAt, owners));
    return syncedTasks.filter(acceptsTask);
  };
  const synchronization = (() => {
    if (deps.mode === 'bots-only') {
      const config = deps.projectConfigRuntime;
      const syncTaskSchedule = makeSyncTaskSchedule(config, async (_projectID, task) => task);
      return { kind: 'bots', syncProject: makeSyncProject<BotScheduledTask>((id) => config.listScheduledTasks(id), syncTaskSchedule) } as const;
    }
    const config = deps.projectConfigRuntime;
    const syncTaskSchedule = makeSyncTaskSchedule(config, (projectID, task, nowMs, owners) => (
      runningRecovery && isProjectTask(task) ? runningRecovery.reconcile(projectID, task, nowMs, owners) : Promise.resolve(task)
    ));
    return { kind: 'project', syncProject: makeSyncProject<ScheduledTask>(async (id, projectPath) => {
      const loops = projectPath && !isChatsScope(id) ? await readProjectLoops(projectPath, logger) : null;
      if (loops) return config.reconcileLoopTasks(id, loops);
      return config.listScheduledTasks(id);
    }, syncTaskSchedule) } as const;
  })();
  const syncProject = synchronization.syncProject;

  const syncAllProjects = async () => {
    const owners = new Map<number, Promise<string | null>>();
    const projects = await listScopes();
    const activeProjectIDs = new Set<string>();
    projectPathByID.clear();
    for (const project of projects) {
      if (!project?.id || !project?.path) continue;
      activeProjectIDs.add(project.id);
      projectPathByID.set(project.id, project.path);
    }
    for (const existingProjectID of Array.from(tasksByProject.keys())) {
      if (!activeProjectIDs.has(existingProjectID)) {
        clearProjectTimers(existingProjectID);
        tasksByProject.delete(existingProjectID);
      }
    }
    for (const projectID of activeProjectIDs) {
      try {
        await syncProject(projectID, owners);
      } catch (error) {
        logger.warn?.('[ScheduledTasks] failed to sync project', { projectID, error: controlErrorFields(error)?.message ?? String(error) });
      }
    }
  };

  const queueTaskRun = (projectID: string, taskID: string, reason: RunReason, scheduledFor?: number) => {
    const taskKey = buildTaskKey(projectID, taskID);
    if (queuedTaskKeys.has(taskKey) || runningTaskKeys.has(taskKey)) {
      return;
    }
    queuedTaskKeys.add(taskKey);
    const item: typeof queue[number] = {
      projectID,
      taskID,
      reason,
    };
    if (isFiniteNumber(scheduledFor)) item.scheduledFor = scheduledFor;
    queue.push(item);
  };

  const canRunTask = (projectID: string) => {
    if (runningGlobalCount >= maxGlobalConcurrency) {
      return false;
    }
    const projectRunning = runningCountByProject.get(projectID) || 0;
    return projectRunning < maxProjectConcurrency;
  };

  const syncKnowledge = (sessionID: string, projectPath: string) => (sessionKnowledgeRuntime
    ? sessionKnowledgeRuntime.sync(sessionID, projectPath, '')
    : Promise.resolve(false));

  const dispatchPrompt = async ({ client, sessionID, projectPath, task, checkContext, mayStart }: RunContext & { sessionID: string; checkContext: string | null; mayStart: MayStart | undefined }) => {
    await syncKnowledge(sessionID, projectPath);

    if (task.execution.goalEnabled) {
      await client.session.synthetic({ sessionID, text: buildGoalIntroText(task.execution.goalTokenBudget), resume: false });
    }

    const promptText = withCheckContext(expandSnippets(task.execution.prompt, projectPath), checkContext);
    const command = parseScheduledCommandPrompt(task?.execution?.prompt);
    await assertMayStart(mayStart);
    if (!command) {
      await client.session.prompt({ sessionID, text: promptText });
      return;
    }

    try {
      await client.session.command({ sessionID, name: command.command, text: command.arguments });
    } catch (error) {
      if (!isCommandNotFoundError(error)) throw error;
      logger.warn?.('[scheduled-tasks] scheduled command is not registered; sending the prompt as plain text', {
        taskID: task.id,
        command: command.command,
        directory: projectPath,
      });
      await client.session.synthetic({
        sessionID,
        text: `Scheduled command "/${command.command}" was not registered in this project after plugin activation. The original prompt is being sent as plain text; the command's side effects did not run.`,
        description: 'Scheduled command fallback',
        resume: false,
      });
      await assertMayStart(mayStart);
      await client.session.prompt({ sessionID, text: promptText });
    }
  };

  const waitForSessionRun = createSessionRunWait({
    readWorktreeIdentity,
    readSessionMetadata: (sessionID, options) => projectExecution().readSessionMetadata(sessionID, options),
    cleanupPause,
  });

  const launchCleanup = (record: ScheduledWorktreeCleanup) => {
    const { projectConfigRuntime, getOpenCodeAuthHeaders } = projectExecution();
    if (pendingCleanups.has(record.sessionID)) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(maxRunDurationMs)]);
    pendingCleanups.set(record.sessionID, controller);
    void (async () => {
      try {
        const exists = await readWorktreeIdentity(record.worktreeDirectory) === record.directoryIdentity;
        let remove = record.phase === 'removing';
        if (exists) {
          if (waitForOpenCodeReady) await waitForOpenCodeReady(10_000, 250);
          const baseUrl = openCodeOrigin();
          remove = await waitForSessionRun({
            client: createScopedClient(record.worktreeDirectory), record, baseUrl,
            authHeaders: getOpenCodeAuthHeaders(), signal,
          });
        }
        signal.throwIfAborted();
        await projectConfigRuntime.finishScheduledWorktreeCleanup(record.projectID, record.sessionID,
          remove ? async (current, resumingRemoval) => {
            const matching = await readWorktreeIdentity(current.worktreeDirectory) === current.directoryIdentity;
            signal.throwIfAborted();
            if (!matching && !resumingRemoval) return;
            const input: RemoveScheduledWorktreeInput = {
              projectDirectory: current.projectDirectory, worktreeDirectory: current.worktreeDirectory,
              branch: current.branch, deleteLocalBranch: true,
            };
            if (!matching) input.removeDirectory = false;
            if (!removeTaskWorktree) throw new TypeError('removeTaskWorktree is not a function');
            return removeTaskWorktree(input);
          } : null, { signal });
      } catch (error) {
        if (controller.signal.aborted) return;
        try {
          if (await readWorktreeIdentity(record.worktreeDirectory) !== record.directoryIdentity) {
            const discarded = await projectConfigRuntime.finishScheduledWorktreeCleanup(record.projectID, record.sessionID, null, { signal });
            if (discarded) return;
          }
        } catch { void undefined; }
        logger.warn?.('[ScheduledTasks] failed to clean up the isolated worktree', {
          projectID: record.projectID, sessionID: record.sessionID,
          worktree: record.worktreeDirectory,
          reason: signal.aborted ? 'cleanup-wait-budget-exceeded' : 'cleanup-failed',
          error: signal.aborted ? controlErrorFields(signal.reason)?.message ?? 'Cleanup wait timed out' : controlErrorFields(error)?.message ?? error,
        });
      } finally {
        if (pendingCleanups.get(record.sessionID) === controller) pendingCleanups.delete(record.sessionID);
      }
    })();
  };

  const runTaskWithWatchdog = async (projectID: string, task: ScheduledRuntimeTask, check: ReturnType<typeof createNewSessionCheck>, reason: RunReason, onSessionCreated: ((sessionID: string, isolation: ScheduledWorktree | null) => Promise<void>) | undefined, occurrence: string, mayStart?: MayStart): Promise<DispatchResult> => {
    const startedAt = Date.now();
    const title = formatScheduledSessionTitle(task, startedAt);
    const projectPath = projectPathByID.get(projectID);
    if (!projectPath) throw new Error('project path is unavailable');

    if (!isProjectTask(task)) {
      if (!runBot) throw new Error('Bots are not available on this server');
      const result = await runBot(projectID, task.botId, occurrence);
      if (!result || !Array.isArray(result.items) || (result.skipped !== true && result.skipped !== false)) {
        throw new Error('Bot dispatch returned an invalid result');
      }
      const finishedAt = Date.now();
      return { directory: projectPath, skipped: result.skipped, durationMs: Math.max(0, finishedAt - startedAt), reason, startedAt, finishedAt };
    }

    const { projectConfigRuntime, getOpenCodeAuthHeaders, isTrustedDirectory } = projectExecution();
    if (isTrustedDirectory && !await isTrustedDirectory(projectPath)) throw new Error('Trust the task project on this machine before running it');
    await assertLoopCheckApproved(projectID, task);
    await assertMayStart(mayStart);
    const checkContext = await check.run(task, projectPath);

    if (waitForOpenCodeReady) {
      await waitForOpenCodeReady(10_000, 250);
    }

    if (task.suggestedScan) {
      if (!runSuggestedScan) throw new Error('Suggested tasks are not available on this server');
      const scan = await runSuggestedScan(projectID, reason);
      if (scan.sessionID) await onSessionCreated?.(scan.sessionID, null);
      const finishedAt = Date.now();
      return {
        sessionID: scan.sessionID ?? undefined,
        directory: scan.directory ?? projectPath,
        skipped: scan.skipped ?? undefined,
        durationMs: Math.max(0, finishedAt - startedAt),
        reason,
        startedAt,
        finishedAt,
      };
    }

    const chatsRun = isChatsScope(projectID) && chatsScope;
    const directory = chatsRun
      ? await chatsRun.createChatDirectory(new Date(startedAt))
      : projectPath;

    let isolation: ScheduledWorktree | null = null;
    if (!chatsRun && task.runInWorktree === true) {
      if (task.cleanupWorktree !== false && !projectConfigRuntime.saveScheduledWorktreeCleanup) {
        throw new Error('Durable worktree cleanup is unavailable');
      }
      const create = createTaskWorktree;
      let gitLike = null;
      if (isGitRepository) {
        try {
          gitLike = await isGitRepository(projectPath);
        } catch (error) {
          throw new Error(`failed to check whether the project is a git repository: ${controlErrorFields(error)?.message || error}`);
        }
      }
      if (!create) {
        throw new Error('failed to create isolated worktree: worktree creation is unavailable');
      }
      if (gitLike !== false) {
        try {
          isolation = await create({
            projectDirectory: projectPath,
            baseBranch: task.baseBranch || undefined,
          });
        } catch (error) {
          throw new Error(`failed to create isolated worktree: ${controlErrorFields(error)?.message || error}`);
        }
      }
      if (!isolation) {
        logger.warn?.('[ScheduledTasks] isolated run fell back to the project directory', {
          projectID,
          taskID: task.id,
          reason: gitLike === false
            ? 'project is not a git repository'
            : 'worktree creation returned no worktree',
        });
      }
    }

    const runDirectory = isolation?.directory ?? directory;

    const baseUrl = openCodeOrigin();
    const authHeaders = getOpenCodeAuthHeaders();
    const client = createScopedClient(runDirectory);
    let selection: Awaited<ReturnType<typeof resolveRunSelection>>;
    let autoRun: boolean;
    let sessionID;
    let cleanupRecord;
    try {
      if (runDirectory !== projectPath && isTrustedDirectory && !await isTrustedDirectory(runDirectory)) throw new Error('Trust the scheduled run folder on this machine');
      selection = await resolveRunSelection(task.execution, client, readSessionDefaults && ((catalog) => readSessionDefaults(projectID, catalog)), logger);
      autoRun = isAutoModel(selection);
      if (autoRun && !resolveAutoSelection) throw new Error('Auto routing is not available on this server. Choose a model.');
      if (!autoRun) await assertAgentAvailable(client, selection.agent);
      const sessionInput: ScheduledSessionInput = {
        title,
        location: { directory: runDirectory },
        metadata: {
          openchamber: {
            kind: 'scheduled',
            automation: { source: 'scheduled-task', taskId: task.id, notify: task.execution.notify ?? 'finish' },
          },
        },
      };
      if (selection.providerID && selection.modelID && !autoRun) {
        const model: ScheduledSessionModel = {
          providerID: selection.providerID,
          id: selection.modelID,
        };
        if (selection.variant) model.variant = selection.variant;
        sessionInput.model = model;
      }
      if (selection.agent) sessionInput.agent = selection.agent;
      await assertMayStart(mayStart);
      const session = await client.session.create(sessionInput);
      sessionID = session?.id;
      if (!sessionID) {
        throw new Error('failed to create session');
      }
      if (isolation && task.cleanupWorktree !== false) {
        const directoryIdentity = await readWorktreeIdentity(isolation.directory);
        if (!directoryIdentity) throw new Error('Run worktree no longer exists');
        const ownerInstance = await readProcessInstance(process.pid);
        if (!ownerInstance) throw new Error('Cannot identify the worktree cleanup owner');
        cleanupRecord = await projectConfigRuntime.saveScheduledWorktreeCleanup(projectID, {
          projectDirectory: projectPath, worktreeDirectory: isolation.directory,
          sessionID, branch: isolation.branch ?? null, startedAt, directoryIdentity,
          ownerPID: process.pid, ownerInstance, phase: 'waiting',
        });
      }
    } catch (error) {
      if (chatsRun) {
        await chatsRun.discardChatDirectory(directory);
      }
      if (isolation) {
        await removeTaskWorktree?.({ projectDirectory: projectPath, worktreeDirectory: isolation.directory, branch: isolation.branch, deleteLocalBranch: true })
          .catch((removeError) => {
            logger.warn?.("[ScheduledTasks] failed to clean up the failed run's worktree", {
              projectID,
              taskID: task.id,
              worktree: isolation.directory,
              error: controlErrorFields(removeError)?.message ?? removeError,
            });
          });
      }
      throw error;
    }

    try {
      await onSessionCreated?.(sessionID, isolation ?? null);

      try {
        emitTaskRunEvent?.({
          projectID,
          taskID: task.id,
          ranAt: startedAt,
          status: 'running',
          sessionID,
        });
      } catch {
        void undefined;
      }

      if (task.execution.permissionAutoAccept && setSessionAutoAccept) {
        try {
          await setSessionAutoAccept(sessionID, true, runDirectory);
        } catch (error) {
          logger.warn?.('[scheduled-tasks] failed to enable permission auto-accept for session', sessionID, controlErrorFields(error)?.message ?? error);
        }
      }

      if (autoRun && resolveAutoSelection) {
        const routed = await resolveAutoSelection({
          sessionId: sessionID,
          directory: runDirectory,
          model: AUTO_MODEL_REF,
          agent: selection.agent,
          requestText: withCheckContext(expandSnippets(task.execution.prompt, runDirectory), checkContext),
        });
        if (!routed) throw new TypeError("Cannot read properties of null (reading 'model')");
        await assertAgentAvailable(client, routed.agent || selection.agent);
        await client.session.switchModel({ sessionID, model: routed.model });
        if (routed.agent && routed.agent !== selection.agent) {
          await client.session.switchAgent({ sessionID, agent: routed.agent });
        }
        selection = { ...selection, providerID: routed.model.providerID, modelID: routed.model.id };
      }

      await assertMayStart(mayStart);
      if (task.execution.goalEnabled) {
        await createSessionGoal({
          baseUrl,
          authHeaders,
          persistSessionGoal,
          sessionID,
          directory: runDirectory,
          objective: withCheckContext(expandSnippets(task.execution.prompt, runDirectory), checkContext),
          tokenBudget: task.execution.goalTokenBudget,
          providerID: selection.providerID ?? undefined,
          modelID: selection.modelID ?? undefined,
          onWarning: (message: string, cause: unknown) => console.warn(`[scheduled-tasks] ${message}:`, controlErrorFields(cause)?.message || cause),
        });
      }

      await dispatchPrompt({ client, sessionID, projectPath: runDirectory, task, checkContext, mayStart });

      const finishedAt = Date.now();
      const result: DispatchResult = {
        sessionID,
        directory: runDirectory,
        durationMs: Math.max(0, finishedAt - startedAt),
        reason,
        startedAt,
        finishedAt,
      };
      if (isolation) result.isolation = { directory: isolation.directory, branch: isolation.branch ?? null };
      return result;
    } finally {
      if (cleanupRecord && started) launchCleanup(cleanupRecord);
    }
  };

  const releaseRunningSlot = (projectID: string, taskKey: string) => {
    runningTaskKeys.delete(taskKey);
    runningGlobalCount = Math.max(0, runningGlobalCount - 1);
    const nextProjectCount = Math.max(0, (runningCountByProject.get(projectID) || 1) - 1);
    if (nextProjectCount === 0) {
      runningCountByProject.delete(projectID);
    } else {
      runningCountByProject.set(projectID, nextProjectCount);
    }
  };

  const scheduleFutureRun = (projectID: string, taskID: string, nextRunAt: number | null | undefined, fromMs = Date.now()) => {
    if (!isFiniteNumber(nextRunAt)) {
      return false;
    }
    const base = Number.isFinite(fromMs) ? fromMs : Date.now();
    if (nextRunAt <= base) {
      return false;
    }
    scheduleTask(projectID, taskID, nextRunAt);
    return true;
  };

  const rearmFromTaskOrCompute = (projectID: string, taskID: string, fallbackTask: ScheduledRuntimeTask, fromMs: number) => {
    const latest = (tasksByProject.get(projectID)?.get(taskID)) || fallbackTask;
    if (!latest?.enabled || !acceptsTask(latest)) {
      return;
    }
    const base = Number.isFinite(fromMs) ? fromMs : Date.now();
    const persistedNext = persistedNextRunAt(latest);
    if (scheduleFutureRun(projectID, taskID, persistedNext, base)) {
      return;
    }
    const computedNext = computeNextRunAt(latest, base);
    scheduleFutureRun(projectID, taskID, computedNext, base);
  };

  const armFolderWait = (projectID: string, taskID: string, due: number, delayMs = scheduling().folderWait.recheckMs) => {
    if (!started) return;
    const { folderWait } = scheduling();
    const taskKey = buildTaskKey(projectID, taskID);
    clearTimerForKey(taskKey);
    timersByTaskKey.set(taskKey, setTimeout(async () => {
      const task = tasksByProject.get(projectID)?.get(taskID);
      if (!task || !isProjectTask(task) || folderWait.pendingFor(task) !== due) return;
      const offline = await folderWait.offlineFolder(projectID);
      const current = tasksByProject.get(projectID)?.get(taskID);
      if (!current || !isProjectTask(current) || folderWait.pendingFor(current) !== due) return;
      if (offline || !canRunTask(projectID)) {
        armFolderWait(projectID, taskID, due);
        return;
      }
      queueTaskRun(projectID, taskID, 'scheduled', due);
      pumpQueue();
    }, delayMs));
  };

  const waitForFolder = async (projectID: string, task: ScheduledTask, due: number, claimed = false): Promise<ScheduledTaskRunResult<ScheduledTask>> => {
    const waited = await scheduling().folderWait.wait(projectID, task, due, { claimed });
    if (!waited.task || !waited.updated) return { ok: false, skipped: true };
    updateInMemoryTask(projectID, waited.task);
    armFolderWait(projectID, task.id, due);
    emitTaskRunEvent?.({ projectID, taskID: task.id, ranAt: Date.now(), status: 'queued' });
    return { ok: false, error: waited.task.state.lastError, statusCode: 503, task: waited.task };
  };

  const consumeBotTask = async (projectID: string, task: ScheduledRuntimeTask) => {
    try {
      const consumed = await projectConfigRuntime.upsertScheduledTask(projectID, { ...task, enabled: false });
      updateInMemoryTask(projectID, consumed.task);
      return consumed.task || task;
    } catch (consumeError) {
      logger.warn?.('[ScheduledTasks] failed to consume one-time task', {
        projectID,
        taskID: task.id,
        error: safeErrorMessage(consumeError),
      });
      return task;
    }
  };

  const runTask = async (projectID: string, taskID: string, reason: RunReason, scheduledFor?: number, mayStart?: MayStart): Promise<ScheduledTaskRunResult> => {
    const task = tasksByProject.get(projectID)?.get(taskID);
    if (!task || !isProjectTask(task) || !projectScheduling || runningTaskKeys.has(buildTaskKey(projectID, taskID))) {
      return dispatchTask(projectID, taskID, reason, scheduledFor, mayStart);
    }
    const { folderWait, onceDelivery } = projectScheduling;
    const pending = folderWait.pendingFor(task) ?? onceDelivery.pendingFor(task);
    if (reason === 'manual' && pending === null) return dispatchTask(projectID, taskID, reason, undefined, mayStart);
    const due = pending ?? scheduledFor;
    if (task.schedule.kind === 'once' && isFiniteNumber(due) && await folderWait.offlineFolder(projectID)) {
      return waitForFolder(projectID, task, due);
    }
    const current = tasksByProject.get(projectID)?.get(taskID);
    if (task.schedule.kind === 'once' && (!current || !sameSchedule(current, task))) return { ok: false, skipped: true };
    return dispatchTask(projectID, taskID, 'scheduled', due);
  };

  const rescheduleAfterSlowAdmission = async (projectID: string, task: ScheduledTask) => {
    const next = computeNextRunAt(task, Date.now());
    if (!isFiniteNumber(next)) return;
    try {
      const saved = await projectConfigRuntime.updateScheduledTaskState(projectID, task.id, { nextRunAt: next });
      if (saved.task) updateInMemoryTask(projectID, saved.task);
    } catch (error) {
      logger.warn?.('[ScheduledTasks] next run state write failed', { projectID, taskID: task.id, error: safeErrorMessage(error) });
    }
    scheduleFutureRun(projectID, task.id, next);
  };

  const dispatchTask = async (projectID: string, taskID: string, reason: RunReason, scheduledFor?: number, mayStart?: MayStart): Promise<ScheduledTaskRunResult> => {
    const task = tasksByProject.get(projectID)?.get(taskID);
    if (!task || !acceptsTask(task) || (reason !== 'manual' && !task.enabled)) {
      return { ok: false, skipped: true };
    }

    if (reason === 'scheduled' && task.schedule.kind === 'once' && isFiniteNumber(scheduledFor) && computeNextRunAt(task, 0) !== scheduledFor) {
      return { ok: false, skipped: true };
    }

    if (task.targetSessionId && isProjectTask(task)) {
      const sessionTasks = existingSessionTasks;
      if (!sessionTasks) return { ok: false, error: 'Existing-session scheduling is unavailable', statusCode: 503 };
      const admit = (claimed: ScheduledTaskStatePatch): Promise<ScheduledTaskRunResult<ScheduledTask>> => sessionTasks.run(projectID, task, reason, scheduledFor, claimed, mayStart);
      if (reason === 'scheduled' && task.schedule.kind === 'once' && isFiniteNumber(scheduledFor)) {
        const { folderWait, onceDelivery } = scheduling();
        return onceDelivery.attempt(projectID, task, scheduledFor, admit, async () => (await folderWait.offlineFolder(projectID) ? waitForFolder(projectID, task, scheduledFor, true) : null));
      }
      const nextRunAt = computeNextRunAt(task, Math.max(Date.now(), (scheduledFor ?? 0) + 1));
      const result = await admit({ nextRunAt: nextRunAt ?? undefined });
      if (reason === 'scheduled' && !scheduleFutureRun(projectID, taskID, nextRunAt)) await rescheduleAfterSlowAdmission(projectID, task);
      return result;
    }

    const taskKey = buildTaskKey(projectID, taskID);
    if (runningTaskKeys.has(taskKey)) {
      return { ok: false, running: true };
    }

    runningTaskKeys.add(taskKey);
    runningGlobalCount += 1;
    runningCountByProject.set(projectID, (runningCountByProject.get(projectID) || 0) + 1);

    try {
      const runStartedAt = Date.now();
      const runningOwner = await runningRecovery?.readOwnOwner();

      if (reason === 'scheduled') {
        if (!isFiniteNumber(scheduledFor)) {
          return { ok: false, skipped: true, reason: 'missing-scheduled-for' };
        }

        const nextAfterClaim = computeNextRunAt(task, Math.max(runStartedAt, scheduledFor + 1));
        const claimPatch = {
          lastScheduledFor: Math.round(scheduledFor),
          lastRunAt: runStartedAt,
          lastStatus: 'running',
          runningOwner,
          waitingForFolder: undefined,
          lastError: undefined,
          lastSessionId: undefined,
          updatedAt: runStartedAt,
          nextRunAt: Number.isFinite(nextAfterClaim) ? nextAfterClaim : undefined,
        };

        const canClaimOccurrence = (candidate: ScheduledRuntimeTask) => {
          if (!candidate?.enabled || !acceptsTask(candidate) || candidate.botId !== task.botId) {
            return false;
          }
          if (task.schedule.kind === 'once' && !sameSchedule(candidate, task)) {
            return false;
          }
          const lastScheduledFor = candidate.state?.lastScheduledFor;
          if (
            isFiniteNumber(lastScheduledFor)
            && Math.abs(lastScheduledFor - scheduledFor) <= TASK_DUE_SLACK_MS
          ) {
            return false;
          }
          return true;
        };

        let claimResult;
        try {
          if (projectConfigRuntime.updateScheduledTaskStateIf) {
            claimResult = await projectConfigRuntime.updateScheduledTaskStateIf(
              projectID,
              taskID,
              canClaimOccurrence,
              claimPatch,
            );
          } else {
            claimResult = await projectConfigRuntime.updateScheduledTaskState(projectID, taskID, claimPatch);
            claimResult = { ...claimResult, updated: Boolean(claimResult?.task) };
          }
        } catch (claimError) {
          const message = safeErrorMessage(claimError);
          logger.warn?.('[ScheduledTasks] occurrence claim failed', {
            projectID,
            taskID,
            error: message,
          });
          rearmFromTaskOrCompute(projectID, taskID, task, Math.max(runStartedAt, scheduledFor + 1));

          const claimFailurePatch: Pick<ScheduledTask['state'], 'lastStatus' | 'lastError' | 'updatedAt'> = {
            lastStatus: 'error',
            lastError: `Scheduled claim failed: ${message}`,
            updatedAt: Date.now(),
          };
          try {
            if (projectConfigRuntime.updateScheduledTaskStateIf) {
              const recorded = await projectConfigRuntime.updateScheduledTaskStateIf(
                projectID,
                taskID,
                (candidate) => {
                  if (!acceptsTask(candidate) || candidate.botId !== task.botId) return false;
                  const lastScheduledFor = candidate.state?.lastScheduledFor;
                  if (
                    isFiniteNumber(lastScheduledFor)
                    && Math.abs(lastScheduledFor - scheduledFor) <= TASK_DUE_SLACK_MS
                  ) {
                    return false;
                  }
                  return true;
                },
                claimFailurePatch,
              );
              if (recorded.task) {
                updateInMemoryTask(projectID, recorded.task);
              }
            } else {
              const recorded = await projectConfigRuntime.updateScheduledTaskState(
                projectID,
                taskID,
                claimFailurePatch,
              );
              if (recorded.task) {
                updateInMemoryTask(projectID, recorded.task);
              }
            }
          } catch {
            updateInMemoryTask(projectID, patchTaskState(task, claimFailurePatch));
          }

          return { ok: false, skipped: true, reason: 'claim-failed', error: message };
        }

        if (!claimResult?.updated) {
          if (claimResult?.task) {
            updateInMemoryTask(projectID, claimResult.task);
            rearmFromTaskOrCompute(
              projectID,
              taskID,
              claimResult.task,
              Math.max(Date.now(), scheduledFor + 1),
            );
          }
          return { ok: false, skipped: true, reason: 'occurrence-claimed' };
        }

        if (claimResult.task) {
          updateInMemoryTask(projectID, claimResult.task);
        }
      } else {
        try {
          if (isProjectTask(task) && runningRecovery) {
            const accepts = mode === 'all' ? undefined : acceptsTask;
            if (!await runningRecovery.claimManualStart(projectID, task, runStartedAt, runningOwner, accepts)) return { ok: false, skipped: true };
          } else {
            const patch = {
              lastRunAt: runStartedAt,
              lastStatus: 'running',
              runningOwner,
              lastError: undefined,
              lastSessionId: undefined,
              updatedAt: runStartedAt,
            };
            const startResult = mode !== 'all'
              ? await projectConfigRuntime.updateScheduledTaskStateIf(projectID, taskID,
                (candidate) => acceptsTask(candidate) && candidate.botId === task.botId, patch)
              : await projectConfigRuntime.updateScheduledTaskState(projectID, taskID, patch);
            if (startResult.task) {
              updateInMemoryTask(projectID, startResult.task);
            }
            if (mode !== 'all' && !startResult.updated) return { ok: false, skipped: true };
          }
        } catch (startError) {
          const message = safeErrorMessage(startError);
          logger.warn?.('[ScheduledTasks] manual start state write failed', {
            projectID,
            taskID,
            error: message,
          });
          return { ok: false, error: message, reason: 'start-state-failed' };
        }
      }

      let status: 'sent' | 'error' | 'skipped' = 'sent';
      let sessionID;
      let sessionDirectory;
      let durationMs = 0;
      let errorMessage;
      let errorStatusCode;
      let runIsolation: RunIsolation | null = null;
      let createdSessionID;
      const check = createNewSessionCheck(runCheckCommand);
      const recordCreatedSession = async (id: string, isolation: RunIsolation | null = null) => {
        createdSessionID = id;
        runIsolation = isolation;
        try {
          const recorded = await projectConfigRuntime.updateScheduledTaskState(projectID, taskID, {
            lastSessionId: id,
            lastRunIsolated: isolation ? true : undefined,
            lastRunBranch: isolation && task.cleanupWorktree === false && isolation.branch
              ? String(isolation.branch)
              : undefined,
          });
          if (recorded.task) {
            updateInMemoryTask(projectID, recorded.task);
          }
        } catch (error) {
          logger.warn?.('[ScheduledTasks] failed to record the run session', {
            projectID,
            taskID,
            error: safeErrorMessage(error),
          });
        }
      };

      try {
        const occurrence = reason === 'scheduled'
          ? `scheduled:${projectID}:${taskID}:${Math.round(scheduledFor ?? 0)}`
          : `manual:${randomUUID()}`;
        const runPromise = runTaskWithWatchdog(projectID, tasksByProject.get(projectID)?.get(taskID) || task, check, reason, recordCreatedSession, occurrence, mayStart);
        let timeoutID: ReturnType<typeof setTimeout> | undefined;
        const timeoutPromise = new Promise<never>((_, reject) => {
          timeoutID = setTimeout(() => {
            reject(new Error('scheduled task run timed out'));
          }, maxRunDurationMs);
        });

        const result = await Promise.race([runPromise, timeoutPromise]).finally(() => {
          if (timeoutID) {
            clearTimeout(timeoutID);
          }
        });
        sessionID = result.sessionID;
        sessionDirectory = result.directory;
        durationMs = result.durationMs;
        status = result.skipped ? 'skipped' : 'sent';
        runIsolation = result.isolation ?? null;
        logger.info?.(
          '[ScheduledTasks] run dispatched',
          { projectID, taskID, status, reason, sessionID, durationMs }
        );
      } catch (error) {
        if (error instanceof TaskCheckSkipped) {
          status = 'skipped';
          errorMessage = error.message;
        } else {
          if (reason === 'scheduled' && task.schedule.kind === 'once' && isFiniteNumber(scheduledFor) && !createdSessionID
            && isProjectTask(task) && projectScheduling && await projectScheduling.folderWait.offlineFolder(projectID)) {
            return await waitForFolder(projectID, task, scheduledFor, true);
          }
          status = 'error';
          errorMessage = safeErrorMessage(error);
          errorStatusCode = controlErrorFields(error)?.statusCode;
          logger.warn?.('[ScheduledTasks] run failed', {
            projectID,
            taskID,
            reason,
            status,
            error: errorMessage,
          });
        }
      }

      const finishedAt = Date.now();
      if (!durationMs) {
        durationMs = Math.max(0, finishedAt - runStartedAt);
      }
      const usesUpOccurrence = task.schedule.kind === 'once' && reason === 'scheduled';
      let latestTask = tasksByProject.get(projectID)?.get(taskID) || task;
      if (usesUpOccurrence && isProjectTask(task)) latestTask = await scheduling().onceDelivery.consume(projectID, task);
      else if (usesUpOccurrence && latestTask.enabled) latestTask = await consumeBotTask(projectID, latestTask);

      const nextRunAt = computeNextRunAt(latestTask, finishedAt);

      const statePatch = {
        ...check.statePatch(status, errorMessage),
        lastDurationMs: durationMs,
        lastSessionId: sessionID ?? createdSessionID,
        lastRunIsolated: runIsolation ? true : undefined,
        lastRunBranch: runIsolation && task.cleanupWorktree === false && runIsolation.branch
          ? String(runIsolation.branch)
          : undefined,
        runningOwner: undefined,
        nextRunAt: Number.isFinite(nextRunAt) ? nextRunAt : undefined,
        updatedAt: finishedAt,
      };

      let stateResult: Pick<ScheduledTaskStateResult<ScheduledRuntimeTask>, 'task'> = { task: null };
      try {
        stateResult = await projectConfigRuntime.updateScheduledTaskState(projectID, taskID, statePatch);
        if (stateResult.task) {
          updateInMemoryTask(projectID, stateResult.task);
          if (stateResult.task.enabled) {
            scheduleFutureRun(
              projectID,
              taskID,
              persistedNextRunAt(stateResult.task),
              finishedAt,
            );
          }
        }
      } catch (persistError) {
        const message = safeErrorMessage(persistError);
        logger.warn?.('[ScheduledTasks] run completion state write failed', {
          projectID,
          taskID,
          reason,
          error: message,
        });

        const recoveredTask = patchTaskState(latestTask, {
          lastStatus: status,
          lastDurationMs: durationMs,
          lastError: status === 'sent' ? undefined : errorMessage,
          lastSessionId: sessionID ?? createdSessionID,
          runningOwner: undefined,
          nextRunAt: isFiniteNumber(nextRunAt) ? nextRunAt : undefined,
          updatedAt: finishedAt,
        });
        updateInMemoryTask(projectID, recoveredTask);

        try {
          const retry = await projectConfigRuntime.updateScheduledTaskState(projectID, taskID, statePatch);
          if (retry.task) {
            updateInMemoryTask(projectID, retry.task);
            stateResult = retry;
            if (retry.task.enabled) {
              scheduleFutureRun(projectID, taskID, persistedNextRunAt(retry.task), finishedAt);
            }
          }
        } catch (retryError) {
          logger.warn?.('[ScheduledTasks] run completion state retry failed', {
            projectID,
            taskID,
            reason,
            error: safeErrorMessage(retryError),
          });
          stateResult = { task: recoveredTask };
          rearmFromTaskOrCompute(projectID, taskID, recoveredTask, finishedAt);
        }

        return {
          ok: status === 'sent' || status === 'skipped',
          status,
          sessionID,
          directory: sessionDirectory,
          task: stateResult.task || recoveredTask,
          error: status === 'sent' ? undefined : errorMessage,
          statusCode: errorStatusCode,
          persistError: message,
          reason: 'completion-state-failed',
        };
      }

      try {
        const event: ScheduledTaskRunEvent = {
          projectID,
          taskID,
          ranAt: finishedAt,
          status,
        };
        if (sessionID) event.sessionID = sessionID;
        if (sessionDirectory) event.directory = sessionDirectory;
        event.taskName = task.name;
        if (status === 'error') event.error = errorMessage;
        if (runIsolation) {
          event.isolated = true;
          event.branch = runIsolation.branch ?? null;
        }
        emitTaskRunEvent?.(event);
      } catch {
        void undefined;
      }

      const result: ScheduledTaskRunResult = {
        ok: status === 'sent' || status === 'skipped',
        status,
        sessionID,
        directory: sessionDirectory,
        task: stateResult.task || null,
        error: errorMessage,
        statusCode: errorStatusCode,
      };
      if (runIsolation) result.isolation = runIsolation;
      return result;
    } finally {
      releaseRunningSlot(projectID, taskKey);
    }
  };

  const pumpQueue = () => {
    if (!started) {
      return;
    }

    let consumed = false;
    for (let index = 0; index < queue.length; index += 1) {
      const item = queue[index];
      if (!item) continue;
      if (!canRunTask(item.projectID)) {
        continue;
      }

      queue.splice(index, 1);
      index -= 1;

      const taskKey = buildTaskKey(item.projectID, item.taskID);
      queuedTaskKeys.delete(taskKey);
      consumed = true;

      void runTask(item.projectID, item.taskID, item.reason, item.scheduledFor)
        .catch((error) => {
          logger.warn?.('[ScheduledTasks] queued run rejected', {
            projectID: item.projectID,
            taskID: item.taskID,
            reason: item.reason,
            error: safeErrorMessage(error),
          });
        })
        .finally(() => {
          pumpQueue();
        });
    }

    if (!consumed && queue.length > 0) {
      return;
    }
  };

  const runNow = async (projectID: string, taskID: string, mayStart?: MayStart): Promise<ScheduledTaskRunResult> => {
    const taskKey = buildTaskKey(projectID, taskID);
    if (runningTaskKeys.has(taskKey)) {
      return {
        ok: false,
        running: true,
        error: 'task is already running',
      };
    }
    if (queuedTaskKeys.has(taskKey)) {
      return {
        ok: false,
        queued: true,
        error: 'task is already queued',
      };
    }

    if (tasksByProject.get(projectID)?.get(taskID)?.botId && !canRunTask(projectID)) {
      return { ok: false, queued: true, error: 'Scheduled task concurrency limit reached' };
    }

    return runTask(projectID, taskID, 'manual', undefined, mayStart);
  };

  const start = async () => {
    if (started) {
      return;
    }
    started = true;
    let cleanups: ScheduledWorktreeCleanup[] = [];
    try {
      if (deps.mode !== 'bots-only') cleanups = await deps.projectConfigRuntime.listScheduledWorktreeCleanups?.() ?? [];
    } catch (error) {
      logger.warn?.('[ScheduledTasks] failed to resume worktree cleanup', controlErrorFields(error)?.message ?? error);
    }
    await syncAllProjects();
    const owners = new Map<number, Promise<string | null>>();
    for (const record of cleanups) {
      if (record.ownerPID > 0 && record.ownerPID !== process.pid && record.ownerInstance) {
        try {
          if (!owners.has(record.ownerPID)) owners.set(record.ownerPID, readProcessInstance(record.ownerPID));
          if (await owners.get(record.ownerPID) === record.ownerInstance) {
            logger.info?.('[ScheduledTasks] cleanup owned by another server instance; skipping', {
              sessionID: record.sessionID, ownerPID: record.ownerPID, worktree: record.worktreeDirectory,
            });
            continue;
          }
        } catch (error) {
          logger.warn?.('[ScheduledTasks] cannot verify cleanup owner; skipping', {
            sessionID: record.sessionID, ownerPID: record.ownerPID, error: controlErrorFields(error)?.message ?? error,
          });
          continue;
        }
      }
      launchCleanup(record);
    }
  };

  const stop = () => {
    if (!started) {
      return;
    }
    started = false;
    for (const controller of pendingCleanups.values()) controller.abort();
    pendingCleanups.clear();
    for (const timer of timersByTaskKey.values()) {
      clearTimeout(timer);
    }
    timersByTaskKey.clear();
    queuedTaskKeys.clear();
    queue.length = 0;
  };

  const getStatus = () => {
    let enabledCount = 0;
    for (const taskMap of tasksByProject.values()) {
      for (const task of taskMap.values()) {
        if (task?.enabled) {
          enabledCount += 1;
        }
      }
    }

    const runningCount = runningTaskKeys.size + (existingSessionTasks?.pendingAdmissions() ?? 0);
    return {
      hasEnabledScheduledTasks: enabledCount > 0,
      hasRunningScheduledTasks: runningCount > 0,
      enabledScheduledTasksCount: enabledCount,
      runningScheduledTasksCount: runningCount, queuedScheduledTasksCount: queuedTaskKeys.size,
    };
  };

  const common = {
    start,
    stop,
    syncAllProjects,
    runNow,
    getStatus,
    validateTarget: (...args: Parameters<ReturnType<typeof createExistingSessionTasks>['validateTarget']>) => {
      if (!existingSessionTasks) throw new TypeError("Cannot read properties of null (reading 'validateTarget')");
      return existingSessionTasks.validateTarget(...args);
    },
    listEligibleTargets: (...args: Parameters<ReturnType<typeof createExistingSessionTasks>['listEligibleTargets']>) => {
      if (!existingSessionTasks) throw new TypeError("Cannot read properties of null (reading 'listEligibleTargets')");
      return existingSessionTasks.listEligibleTargets(...args);
    },
    beforeScheduledTaskSend: (...args: Parameters<ReturnType<typeof createExistingSessionTasks>['beforeSend']>) => {
      if (!existingSessionTasks) throw new TypeError("Cannot read properties of null (reading 'beforeSend')");
      return existingSessionTasks.beforeSend(...args);
    },
    onScheduledTaskResult: async (...args: Parameters<ReturnType<typeof createExistingSessionTasks>['result']>) => {
      if (!existingSessionTasks) throw new TypeError("Cannot read properties of null (reading 'result')");
      return scheduling().onceDelivery.settle(args[0].projectId, args[1], await existingSessionTasks.result(...args));
    },
    cancelWaitingPrompt: async (projectID: string, taskID: ScheduledTaskInput['id']) => projectScheduling?.onceDelivery.cancel(projectID, taskID),
  };
  if (synchronization.kind === 'bots') {
    return { kind: 'bots', runtime: { ...common, syncProject: synchronization.syncProject } } as const;
  }
  return { kind: 'project', runtime: { ...common, syncProject: synchronization.syncProject } } as const;
};

type BuiltRuntime = ReturnType<typeof buildScheduledTasksRuntime>;
export type ProjectScheduledTasksRuntime = Extract<BuiltRuntime, { kind: 'project' }>['runtime'];
type BotScheduledTasksRuntime = Extract<BuiltRuntime, { kind: 'bots' }>['runtime'];

export function createScheduledTasksRuntime(deps: ProjectScheduledTasksDependencies): ProjectScheduledTasksRuntime;
export function createScheduledTasksRuntime(deps: BotScheduledTasksDependencies): BotScheduledTasksRuntime;
export function createScheduledTasksRuntime(deps: ScheduledTasksDependencies): ProjectScheduledTasksRuntime | BotScheduledTasksRuntime;
export function createScheduledTasksRuntime(deps: ScheduledTasksDependencies): ProjectScheduledTasksRuntime | BotScheduledTasksRuntime {
  return buildScheduledTasksRuntime(deps).runtime;
}
