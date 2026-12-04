import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionGoalRuntime } from './runtime.js';
import { SESSION_ID, activeGoal, assistantRecord, v2OpenCode } from './runtime.fixture.js';

const runtimes = [];
const posts = (server) => server.calls.filter((call) => call.method === 'POST');

const setup = ({ goal = {}, server = {}, backend = {}, services = {} } = {}) => {
  const captured = v2OpenCode({ messages: [assistantRecord({ finish: 'length' })], ...server });
  const local = v2OpenCode({ messages: [assistantRecord({ finish: 'length' })] });
  const metadata = { openchamber: { goal: activeGoal(goal) } };
  const executionBackend = {
    buildOpenCodeUrl: (route) => `http://captured.test${route}`,
    getOpenCodeAuthHeaders: () => ({ 'x-test-backend': 'captured' }),
    fetchImpl: vi.fn(async (url, init) => {
      expect(new URL(String(url)).origin).toBe('http://captured.test');
      expect(init.headers['x-test-backend']).toBe('captured');
      return captured.fetchImpl(url, init);
    }),
    readObjective: vi.fn(async () => 'Captured objective'),
    listRecoverySessions: vi.fn(async () => [{ sessionId: SESSION_ID, directory: '/repo', metadata }]),
    ...backend,
  };
  const persistSessionGoal = vi.fn(async (_id, _directory, next, canWrite) => {
    if (canWrite && !canWrite(metadata)) return false;
    const written = next.update ? next.update(metadata) : next;
    if (!written) return false;
    metadata.openchamber.goal = written;
    return true;
  });
  const options = {
    getSmallModelService: vi.fn(async () => { throw new Error('inference is outside this test'); }),
    classifierEndpoint: vi.fn(async () => { throw new Error('inference is outside this test'); }),
    isEnabled: () => true,
    getChecker: () => 'small-model',
    getMaxAutoTurns: () => 20,
    idleQuietMs: 1,
    kickoffQuietMs: 1,
    recheckMs: 1_000,
    readSessionMetadata: vi.fn(async () => metadata),
    persistSessionGoal,
    ...services,
  };
  const runtime = createSessionGoalRuntime({ ...options, executionBackend });
  runtimes.push(runtime);
  return { runtime, metadata, captured, local, executionBackend, options, persistSessionGoal };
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

describe('captured goal backend', () => {
  it.each([
    ['classifier', 'classifier', 0],
    ['small-model', 'classifier', 1],
    ['small-model', 'small-model', 0],
  ])('stops on refused %s admission with %s selected and %i primary calls', async (refusedChecker, selected, primaryCalls) => {
    const admitAudit = vi.fn(async ({ checker }) => ({ kind: checker === refusedChecker ? 'refused' : 'admitted' }));
    const ask = vi.fn(async () => { throw new Error('Jev responded 503'); });
    const generate = vi.fn(async () => ({ text: '{"all_done":false,"remaining":true,"needs_user":false}' }));
    const test = setup({
      goal: { auditFailStreak: 1 },
      server: { messages: [assistantRecord()] },
      services: {
        admitAudit, jev: { ask }, getChecker: () => selected,
        classifierEndpoint: async () => ({ url: 'https://jev.test', model: 'jev-test', headers: {} }),
        getSmallModelService: async () => ({ generateSmallModelText: generate }),
      },
    });
    const previous = { ...test.metadata.openchamber.goal };

    await test.runtime.recoverActiveGoals();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(admitAudit.mock.calls.map(([attempt]) => attempt.checker)).toEqual(
      primaryCalls ? ['classifier', 'small-model'] : [selected],
    );
    expect(admitAudit.mock.calls.at(-1)[0]).toMatchObject({
      sessionId: SESSION_ID, directory: '/repo', goal: previous, checker: refusedChecker,
    });
    expect(ask).toHaveBeenCalledTimes(primaryCalls);
    expect(generate).not.toHaveBeenCalled();
    expect(test.metadata.openchamber.goal).toEqual(previous);
    expect(test.persistSessionGoal).not.toHaveBeenCalled();
    expect(posts(test.captured)).toEqual([]);
  });

  it.each([undefined, async () => ({ kind: 'admitted' })])('keeps ordinary fallback after an unavailable classifier with admission %s', async (admitAudit) => {
    const ask = vi.fn(async () => { throw new Error('Jev responded 503'); });
    const generate = vi.fn(async () => ({
      text: '{"all_done":false,"remaining":true,"needs_user":false}', providerID: 'session-provider', modelID: 'small',
    }));
    const test = setup({
      server: { messages: [assistantRecord()] },
      services: {
        admitAudit,
        jev: { ask }, getChecker: () => 'classifier',
        classifierEndpoint: async () => ({ url: 'https://jev.test', model: 'jev-test', headers: {} }),
        getSmallModelService: async () => ({ generateSmallModelText: generate }),
      },
    });

    await test.runtime.recoverActiveGoals();
    await vi.advanceTimersByTimeAsync(1);

    expect(ask).toHaveBeenCalledTimes(1);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(posts(test.captured)).toHaveLength(1);
    expect(test.metadata.openchamber.goal).toMatchObject({
      status: 'active', turnsUsed: 1, auditFailStreak: 0, evaluationProviderID: 'session-provider', evaluationModelID: 'small',
    });
  });

  it('does not turn an admission exception into an unchecked continuation', async () => {
    const admitAudit = vi.fn(async () => { throw new Error('owner unavailable'); });
    const test = setup({
      goal: { auditFailStreak: 1 },
      server: { messages: [assistantRecord()] },
      services: { admitAudit },
    });
    const previous = { ...test.metadata.openchamber.goal };

    await test.runtime.recoverActiveGoals();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(admitAudit).toHaveBeenCalledTimes(1);
    expect(test.options.getSmallModelService).not.toHaveBeenCalled();
    expect(test.metadata.openchamber.goal).toEqual(previous);
    expect(test.persistSessionGoal).not.toHaveBeenCalled();
    expect(posts(test.captured)).toEqual([]);
  });

  it.each([
    ['pause', { status: 'paused' }],
    ['replacement', { id: 'replacement', turnsUsed: 1 }],
  ])('drops an admitted stale audit after %s while admission waits', async (_name, patch) => {
    const gate = Promise.withResolvers();
    const admitAudit = vi.fn(() => gate.promise);
    const ask = vi.fn();
    const generate = vi.fn();
    const test = setup({
      server: { messages: [assistantRecord()] },
      services: {
        admitAudit, jev: { ask }, getChecker: () => 'classifier',
        classifierEndpoint: async () => ({ url: 'https://jev.test', model: 'jev-test', headers: {} }),
        getSmallModelService: async () => ({ generateSmallModelText: generate }),
      },
    });
    await test.runtime.recoverActiveGoals();
    await vi.advanceTimersByTimeAsync(1);
    expect(admitAudit).toHaveBeenCalledTimes(1);
    test.metadata.openchamber.goal = { ...test.metadata.openchamber.goal, ...patch };
    await test.runtime.notifyGoalChanged(SESSION_ID, '/repo', test.metadata);

    gate.resolve({ kind: 'admitted' });
    await vi.advanceTimersByTimeAsync(0);

    expect(ask).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
    expect(test.persistSessionGoal).not.toHaveBeenCalled();
    expect(posts(test.captured)).toEqual([]);
    expect(test.metadata.openchamber.goal).toMatchObject(patch);
  });

  it('recovers, resolves objectives, waits for child and shell activity, and continues independently of a local loop', async () => {
    let active = { ses_child: { type: 'running' } };
    const shells = [{ status: 'running', command: 'build', metadata: { sessionID: SESSION_ID }, time: { started: 10 } }];
    const test = setup({
      goal: { objectiveFile: true },
      server: { active: () => active, childPages: [[{ id: 'ses_child', parentID: SESSION_ID }]], shells },
    });
    const localMetadata = { openchamber: { goal: activeGoal({ objective: 'Local objective' }) } };
    const localRuntime = createSessionGoalRuntime({
      ...test.options,
      buildOpenCodeUrl: (route) => `http://local.test${route}`,
      getOpenCodeAuthHeaders: () => ({}),
      readSessionMetadata: async () => localMetadata,
      persistSessionGoal: async (_id, _directory, goal) => { localMetadata.openchamber.goal = goal; },
    });
    runtimes.push(localRuntime);

    await test.runtime.recoverActiveGoals();
    await localRuntime.notifyGoalChanged(SESSION_ID, '/repo', localMetadata);
    await vi.advanceTimersByTimeAsync(1);
    expect(posts(test.captured)).toHaveLength(0);
    expect(posts(test.local)).toHaveLength(1);
    active = {};
    await vi.advanceTimersByTimeAsync(1_000);
    expect(posts(test.captured)).toHaveLength(0);
    shells.length = 0;
    await vi.advanceTimersByTimeAsync(1_000);

    expect(posts(test.captured)).toHaveLength(1);
    expect(posts(test.captured)[0].body.text).toContain('Captured objective');
    expect(posts(test.local)[0].body.text).toContain('Local objective');
    expect(test.metadata.openchamber.goal).toMatchObject({ status: 'active', turnsUsed: 1 });
    expect(localMetadata.openchamber.goal).toMatchObject({ status: 'active', turnsUsed: 1 });
    expect(test.executionBackend.listRecoverySessions).toHaveBeenCalledTimes(1);
    expect(new Set(test.captured.calls.map((call) => call.path))).toEqual(new Set([
      `/api/session/${SESSION_ID}`, '/api/session/active', '/api/session/ses_child',
      '/api/experimental/job', `/api/session/${SESSION_ID}/message`, '/api/shell',
      `/api/session/${SESSION_ID}/prompt`,
    ]));
    expect(test.options.getSmallModelService).not.toHaveBeenCalled();
    expect(test.options.classifierEndpoint).not.toHaveBeenCalled();
  });

  it('resolves a missing directory and resumes an aborted tail through the captured backend', async () => {
    const test = setup({
      goal: { statusReason: 'resumed', objectiveFile: true },
      server: { messages: [assistantRecord({ error: { type: 'MessageAbortedError' } })], jobs: [] },
    });
    await test.runtime.notifyGoalChanged(SESSION_ID, '', test.metadata);
    await vi.advanceTimersByTimeAsync(250);

    expect(posts(test.captured)).toHaveLength(1);
    expect(posts(test.captured)[0].query.directory).toBe('/repo');
    expect(posts(test.captured)[0].body.text).toContain('Captured objective');
    expect(test.local.calls).toEqual([]);
    expect(test.metadata.openchamber.goal).toMatchObject({ status: 'active', turnsUsed: 1, statusReason: '' });
    test.runtime.processPayload({ type: 'session.idle', properties: { sessionID: SESSION_ID, aborted: true } }, '/repo');
    await vi.advanceTimersByTimeAsync(0);
    expect(test.metadata.openchamber.goal.status).toBe('paused');
  });

  it.each([
    ['absent objective', { goal: { objectiveFile: true, objective: '' }, backend: { readObjective: async () => null } }],
    ['failed objective', { goal: { objectiveFile: true }, backend: { readObjective: async () => { throw new Error('unavailable'); } } }],
    ['unknown activity', { server: { active: null } }],
    ['failed child read', { server: { active: { ses_child: { type: 'running' } }, childrenStatus: 503 } }],
    ['failed messages', { server: { messageRead: async () => { throw new Error('unavailable'); } } }],
    ['failed session', { server: { sessionRead: async () => { throw new Error('unavailable'); } } }],
  ])('preserves the goal after %s without trying the local backend', async (_name, options) => {
    const test = setup(options);
    const previous = { ...test.metadata.openchamber.goal };
    await test.runtime.notifyGoalChanged(SESSION_ID, '/repo', test.metadata);
    await vi.advanceTimersByTimeAsync(1);

    expect(test.metadata.openchamber.goal).toEqual(previous);
    expect(test.persistSessionGoal).not.toHaveBeenCalled();
    expect(posts(test.captured)).toEqual([]);
    expect(test.local.calls).toEqual([]);
    expect(test.options.getSmallModelService).not.toHaveBeenCalled();
  });

  it.each([null, 'failure'])('keeps pending work when scoped recovery is unavailable: %s', async (result) => {
    const test = setup({ backend: { listRecoverySessions: async () => {
      if (result === 'failure') throw new Error('unavailable');
      return result;
    } } });
    await test.runtime.notifyGoalChanged(SESSION_ID, '/repo', test.metadata);
    await test.runtime.recoverActiveGoals();
    await vi.advanceTimersByTimeAsync(1);

    expect(posts(test.captured)).toHaveLength(1);
    expect(test.metadata.openchamber.goal).toMatchObject({ status: 'active', turnsUsed: 1 });
    expect(test.local.calls).toEqual([]);
  });
});
