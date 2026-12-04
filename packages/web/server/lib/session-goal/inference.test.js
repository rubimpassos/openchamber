import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SmallModelAdmissionRefusedError } from '../small-model/generation.js';
import { createSessionGoalRuntime } from './runtime.js';
import { SESSION_ID, activeGoal, assistantRecord, v2OpenCode } from './runtime.fixture.js';

const runtimes = [];
const answer = { text: '{"all_done":false,"remaining":true,"needs_user":false}' };
const refusal = () => new SmallModelAdmissionRefusedError({
  providerID: 'captured', modelID: 'flash', source: 'session-model',
  directory: '/repo', sessionID: SESSION_ID, prompt: 'audit',
  signal: new AbortController().signal, attempt: 0, catalogAttempt: 0, structuredOutputAttempt: 0,
});

const setup = (services = {}) => {
  const server = v2OpenCode({ messages: [assistantRecord()], jobs: [] });
  const metadata = { openchamber: { goal: activeGoal() } };
  const generate = vi.fn(async () => answer);
  const persistSessionGoal = vi.fn(async (_id, _directory, next, canWrite) => {
    if (canWrite && !canWrite(metadata)) return false;
    metadata.openchamber.goal = next;
    return true;
  });
  const runtime = createSessionGoalRuntime({
    executionBackend: {
      buildOpenCodeUrl: (route) => `http://captured.test${route}`,
      getOpenCodeAuthHeaders: () => ({}),
      fetchImpl: server.fetchImpl,
      readObjective: async () => null,
      listRecoverySessions: async () => [],
    },
    readSessionMetadata: async () => metadata,
    persistSessionGoal,
    getSmallModelService: async () => ({ generateSmallModelText: generate }),
    getChecker: () => 'small-model',
    isEnabled: () => true,
    getMaxAutoTurns: () => 20,
    idleQuietMs: 1, kickoffQuietMs: 1, recheckMs: 1_000,
    ...services,
  });
  runtimes.push(runtime);
  const start = async () => {
    await runtime.notifyGoalChanged(SESSION_ID, '/repo', metadata);
    await vi.advanceTimersByTimeAsync(1);
  };
  return { runtime, metadata, generate, persistSessionGoal, start, server };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('goal inference authority', () => {
  it.each(['setup', 'generation'])('stops a typed refusal during %s without accounting, continuation or retry', async (stage) => {
    const error = refusal();
    const generate = vi.fn(async () => { throw error; });
    const test = setup({
      getSmallModelService: async () => {
        if (stage === 'setup') throw error;
        return { generateSmallModelText: generate };
      },
    });
    const previous = structuredClone(test.metadata);
    await test.start();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(generate).toHaveBeenCalledTimes(stage === 'setup' ? 0 : 1);
    expect(test.metadata).toEqual(previous);
    expect(test.persistSessionGoal).not.toHaveBeenCalled();
    expect(test.server.calls.filter(({ method }) => method === 'POST')).toEqual([]);
  });

  it('retains unchecked continuation for a provider error carrying the refusal name', async () => {
    const test = setup();
    test.generate.mockRejectedValueOnce(Object.assign(new Error('provider unavailable'), {
      name: 'SmallModelAdmissionRefusedError',
    }));
    await test.start();

    expect(test.metadata.openchamber.goal).toMatchObject({ status: 'active', turnsUsed: 1, auditFailStreak: 1 });
    expect(test.server.calls.filter(({ method }) => method === 'POST')).toHaveLength(1);
  });

  it.each([
    ['pause', { status: 'paused' }],
    ['replacement', { id: 'replacement', turnsUsed: 1 }],
  ])('skips fallback after authoritative %s even before its notification arrives', async (_name, patch) => {
    const gate = Promise.withResolvers();
    const ask = vi.fn(() => gate.promise);
    const test = setup({
      getChecker: () => 'classifier',
      classifierEndpoint: async () => ({ url: 'https://jev.test', model: 'jev-test', headers: {} }),
      jev: { ask },
    });
    await test.start();
    expect(ask).toHaveBeenCalledTimes(1);
    Object.assign(test.metadata.openchamber.goal, patch);
    const previous = structuredClone(test.metadata);
    gate.resolve({ answers: {} });
    await vi.advanceTimersByTimeAsync(0);

    expect(test.metadata).toEqual(previous);
    expect(test.persistSessionGoal).not.toHaveBeenCalled();
    expect(test.generate).not.toHaveBeenCalled();
    expect(test.server.calls.filter(({ method }) => method === 'POST')).toEqual([]);
  });

  it.each(['pause', 'replacement', 'stop'])('drops a late audit after notified %s', async (change) => {
    const gate = Promise.withResolvers();
    const test = setup();
    test.generate.mockImplementationOnce(() => gate.promise);
    await test.start();
    if (change === 'stop') test.runtime.stop();
    else {
      Object.assign(test.metadata.openchamber.goal, change === 'pause' ? { status: 'paused' } : { id: 'replacement', status: 'paused' });
      await test.runtime.notifyGoalChanged(SESSION_ID, '/repo', test.metadata);
    }
    const previous = structuredClone(test.metadata);
    gate.resolve(answer);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(test.metadata).toEqual(previous);
    expect(test.persistSessionGoal).not.toHaveBeenCalled();
    expect(test.server.calls.filter(({ method }) => method === 'POST')).toEqual([]);
  });
});
