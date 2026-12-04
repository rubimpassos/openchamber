import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionGoalRuntime } from './runtime.js';
import { SESSION_ID, activeGoal, assistantRecord, v2OpenCode } from './runtime.fixture.js';

const runtimes = [];
const refused = () => ({ kind: 'known-unsent' });

const setup = (dispatch = async () => refused()) => {
  const server = v2OpenCode({ messages: [assistantRecord({ finish: 'length' })], jobs: [] });
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('unexpected local request'); }));
  const metadata = { openchamber: { goal: activeGoal({ auditFailStreak: 1 }) } };
  const beforeRollback = vi.fn(async () => {});
  const persistSessionGoal = vi.fn(async (_id, _directory, next, canWrite) => {
    if ('update' in next) await beforeRollback();
    if (canWrite && !canWrite(metadata)) return false;
    const written = 'update' in next ? next.update(metadata) : next;
    if (!written) return false;
    metadata.openchamber.goal = written;
    return true;
  });
  const dispatchContinuation = vi.fn(dispatch);
  const runtime = createSessionGoalRuntime({
    executionBackend: {
      buildOpenCodeUrl: (route) => `http://captured.test${route}`,
      getOpenCodeAuthHeaders: () => ({}),
      fetchImpl: server.fetchImpl,
      readObjective: async () => null,
      listRecoverySessions: async () => [],
    },
    dispatchContinuation,
    readSessionMetadata: async () => metadata,
    persistSessionGoal,
    isEnabled: () => true,
    getMaxAutoTurns: () => 20,
    idleQuietMs: 1,
    kickoffQuietMs: 1,
    recheckMs: 1_000,
    getSmallModelService: async () => { throw new Error('no inference in this test'); },
  });
  runtimes.push(runtime);
  const start = async () => {
    await runtime.notifyGoalChanged(SESSION_ID, '/repo', metadata);
    await vi.advanceTimersByTimeAsync(1);
  };
  const change = async (patch) => {
    metadata.openchamber.goal = { ...metadata.openchamber.goal, ...patch };
    await runtime.notifyGoalChanged(SESSION_ID, '/repo', metadata);
  };
  return { runtime, metadata, server, dispatchContinuation, persistSessionGoal, beforeRollback, start, change };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('known-unsent goal continuations', () => {
  it('returns the reserved turn, preserves accounting, and waits for an authoritative wake', async () => {
    const test = setup();
    await test.start();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(test.metadata.openchamber.goal).toMatchObject({
      status: 'active', turnsUsed: 0, tokensUsed: 170,
      lastAccountedMessageID: 'msg_a1', auditFailStreak: 1,
    });
    expect(test.dispatchContinuation).toHaveBeenCalledTimes(1);
    expect(test.server.calls.filter((call) => call.method === 'POST')).toEqual([]);
    test.dispatchContinuation.mockImplementationOnce(({ submit }) => submit());
    test.runtime.processPayload({ type: 'session.status', properties: { sessionID: SESSION_ID, status: { type: 'idle' } } }, '/repo');
    await vi.advanceTimersByTimeAsync(1);
    expect(test.metadata.openchamber.goal.turnsUsed).toBe(1);
    expect(test.server.calls.filter((call) => call.method === 'POST')).toHaveLength(1);
  });

  it.each([
    ['submitted', async ({ submit }) => submit(), 1],
    ['uncertain before submission', async () => { throw new Error('unknown outcome'); }, 0],
    ['uncertain after submission', async ({ submit }) => { await submit(); throw new Error('lost acknowledgement'); }, 1],
    ['unspecified outcome', async () => undefined, 0],
  ])('keeps the reservation charged for %s', async (_name, dispatch, posts) => {
    const test = setup(dispatch);
    await test.start();

    expect(test.metadata.openchamber.goal.turnsUsed).toBe(1);
    expect(test.server.calls.filter((call) => call.method === 'POST')).toHaveLength(posts);
  });

  it('returns only the turn when Pause arrives during application dispatch', async () => {
    const gate = Promise.withResolvers();
    const test = setup(() => gate.promise);
    await test.start();
    await test.change({ status: 'paused', statusReason: 'user pause', objective: 'Edited objective' });
    gate.resolve(refused());
    await vi.advanceTimersByTimeAsync(0);

    expect(test.metadata.openchamber.goal).toMatchObject({
      status: 'paused', statusReason: 'user pause', objective: 'Edited objective', turnsUsed: 0,
    });
    expect(test.server.calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  it.each([
    ['replacement', { id: 'goal_replacement', turnsUsed: 1, status: 'paused' }],
    ['reset Resume', { statusReason: 'resumed', turnsUsed: 0 }],
    ['different reservation', { turnsUsed: 2 }],
  ])('does not refund an old refusal after %s during dispatch', async (_name, patch) => {
    const gate = Promise.withResolvers();
    const test = setup(() => gate.promise);
    await test.start();
    await test.change(patch);
    const expected = { ...test.metadata.openchamber.goal };
    gate.resolve(refused());
    await vi.advanceTimersByTimeAsync(0);

    expect(test.metadata.openchamber.goal).toEqual(expected);
    expect(test.server.calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  it.each([
    ['replacement', { id: 'goal_replacement', status: 'paused', turnsUsed: 1 }],
    ['reset Resume with a reused count', { statusReason: 'resumed', turnsUsed: 0 }],
  ])('rejects a queued refund after %s at transaction time', async (_name, patch) => {
    const gate = Promise.withResolvers();
    const test = setup();
    test.beforeRollback.mockImplementationOnce(() => gate.promise);
    await test.start();
    await test.change(patch);
    // Another owner write may reuse the old reservation's count before the queued transaction runs.
    test.metadata.openchamber.goal = { ...test.metadata.openchamber.goal, turnsUsed: 1 };
    const expected = { ...test.metadata.openchamber.goal };
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);

    expect(test.metadata.openchamber.goal).toEqual(expected);
  });

  it('retries a failed refund without retrying inference', async () => {
    const gate = Promise.withResolvers();
    const test = setup(() => gate.promise);
    await test.start();
    test.beforeRollback.mockRejectedValueOnce(new Error('store unavailable'));
    gate.resolve(refused());
    await vi.advanceTimersByTimeAsync(0);
    expect(test.metadata.openchamber.goal.turnsUsed).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(test.metadata.openchamber.goal.turnsUsed).toBe(0);
    expect(test.dispatchContinuation).toHaveBeenCalledTimes(1);
    expect(test.server.calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  it('leaves the reservation charged if shutdown ends ownership before the refusal returns', async () => {
    const gate = Promise.withResolvers();
    const test = setup(() => gate.promise);
    await test.start();
    test.runtime.stop();
    gate.resolve(refused());
    await vi.advanceTimersByTimeAsync(60_000);

    expect(test.metadata.openchamber.goal.turnsUsed).toBe(1);
    expect(test.persistSessionGoal).toHaveBeenCalledTimes(1);
  });
});
