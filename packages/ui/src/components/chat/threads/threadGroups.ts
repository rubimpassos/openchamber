import type { LeadChild } from '../column/leadTracks';

export const THREAD_GROUPS = ['ready', 'waiting', 'working', 'idle', 'resolved'] as const;
export type ThreadGroup = typeof THREAD_GROUPS[number];

export const threadGroupOf = (state: LeadChild['state'], facts: { asked: boolean; openPullRequest: boolean }): ThreadGroup => {
  if (facts.asked || state?.kind === 'asksYou') return 'waiting';
  if (state?.kind === 'working' || state?.kind === 'waiting') return 'working';
  if (state?.kind === 'done') return facts.openPullRequest ? 'ready' : 'resolved';
  return 'idle';
};

type Step = { content: string; status: 'pending' | 'in_progress' | 'completed' | 'cancelled' };

const SHOWN_STEPS = 6;
const SHOWN_DONE = 2;

export const shownSteps = <T extends Step>(steps: readonly T[]) => {
  const done = steps.filter((step) => step.status === 'completed');
  const open = [
    ...steps.filter((step) => step.status === 'in_progress'),
    ...steps.filter((step) => step.status === 'pending'),
  ];
  const recent = done.slice(-Math.max(SHOWN_DONE, SHOWN_STEPS - open.length));
  const shownOpen = open.slice(0, SHOWN_STEPS - recent.length);
  return { earlier: done.length - recent.length, shown: [...recent, ...shownOpen], later: open.length - shownOpen.length };
};

export const startedBetween = (startedAt: number, from: number, to: number): boolean => startedAt >= from && startedAt < to;
