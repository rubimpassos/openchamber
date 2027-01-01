import { describe, expect, test } from 'bun:test';
import { shownSteps, threadGroupOf } from './threadGroups';

const quiet = { asked: false, openPullRequest: false };

describe('threadGroupOf', () => {
  test('a question for the user wins over running work', () => {
    expect(threadGroupOf({ kind: 'working' }, { ...quiet, asked: true })).toBe('waiting');
    expect(threadGroupOf({ kind: 'asksYou', permission: true, form: false }, quiet)).toBe('waiting');
  });

  test('finished work waits for review only while its pull request is open', () => {
    expect(threadGroupOf({ kind: 'done' }, { ...quiet, openPullRequest: true })).toBe('ready');
    expect(threadGroupOf({ kind: 'done' }, quiet)).toBe('resolved');
  });

  test('a thread without a report or that failed is idle', () => {
    expect(threadGroupOf(null, quiet)).toBe('idle');
    expect(threadGroupOf({ kind: 'failed' }, { ...quiet, openPullRequest: true })).toBe('idle');
  });
});

describe('shownSteps', () => {
  const step = (content: string, status: 'pending' | 'in_progress' | 'completed' | 'cancelled') => ({ content, status });

  test('keeps the latest finished steps, then current before pending, and counts the rest', () => {
    const steps = [
      step('a', 'completed'), step('b', 'completed'), step('c', 'completed'), step('x', 'cancelled'),
      step('p1', 'pending'), step('now', 'in_progress'), step('p2', 'pending'), step('p3', 'pending'), step('p4', 'pending'),
    ];
    const { earlier, shown, later } = shownSteps(steps);
    expect(shown.map(({ content }) => content)).toEqual(['b', 'c', 'now', 'p1', 'p2', 'p3']);
    expect([earlier, later]).toEqual([1, 1]);
  });

  test('a finished list fills the space with finished steps', () => {
    const { earlier, shown } = shownSteps(Array.from({ length: 8 }, (_, index) => step(String(index), 'completed')));
    expect([earlier, shown.length]).toEqual([2, 6]);
  });
});
