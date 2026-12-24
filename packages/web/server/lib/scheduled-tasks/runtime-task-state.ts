import type { ScheduledTask, ScheduledTaskState } from '../projects/contracts.js';
import type { BotScheduledTask } from '../bots/owner-config.js';
import { isNumber } from '../shared/object-guards.js';
import { computeNextRunAt as computeProjectNextRunAt, type ScheduleInput } from './next-run.js';

export type ScheduledRuntimeTask = ScheduledTask | BotScheduledTask;

export const isProjectTask = (task: ScheduledRuntimeTask): task is ScheduledTask => !task.botId;

export const patchTaskState = (task: ScheduledRuntimeTask, patch: Partial<ScheduledTaskState>): ScheduledRuntimeTask => isProjectTask(task)
  ? { ...task, state: { ...task.state, ...patch } }
  : { ...task, state: { ...task.state, ...patch } };

export const persistedNextRunAt = (task: ScheduledRuntimeTask) => {
  const value = task.state?.nextRunAt;
  return isNumber(value) && Number.isFinite(value) ? value : undefined;
};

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

export const sameSchedule = (a: ScheduledRuntimeTask, b: ScheduledRuntimeTask) => JSON.stringify(a.schedule) === JSON.stringify(b.schedule);

/** Whether nothing that decides the next run changed between two reads of one task. */
export const sameRunState = (a: ScheduledRuntimeTask, b: ScheduledRuntimeTask) => persistedNextRunAt(a) === persistedNextRunAt(b)
  && a.state?.lastScheduledFor === b.state?.lastScheduledFor
  && (!isProjectTask(a) || !isProjectTask(b)
    || (a.state.sendRetry?.due === b.state.sendRetry?.due && a.state.waitingForFolder === b.state.waitingForFolder));
