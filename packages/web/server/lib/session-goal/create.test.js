import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SmallModelAdmissionRefusedError } from '../small-model/generation.js';

const writeObjectiveMock = vi.fn(async () => undefined);
const generateSmallModelTextMock = vi.fn(async () => ({ text: '' }));

vi.mock('./objectives.js', () => ({
  GOAL_OBJECTIVE_CHAR_LIMIT: 5_000,
  writeObjective: writeObjectiveMock,
}));

vi.mock('../small-model/index.js', () => ({
  generateSmallModelText: generateSmallModelTextMock,
}));

const { buildGoalIntroText, createSessionGoal } = await import('./create.js');

describe('session goal creation', () => {
  beforeEach(() => {
    writeObjectiveMock.mockReset().mockResolvedValue(undefined);
    generateSmallModelTextMock.mockReset().mockResolvedValue({ text: '' });
  });

  it('saves the goal in OpenChamber\'s own store, never through OpenCode', async () => {
    const fetchMock = vi.fn();
    const persistSessionGoal = vi.fn(async () => undefined);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchMock;
    try {
      const goal = await createSessionGoal({
        baseUrl: 'http://opencode.test',
        authHeaders: { Authorization: 'Bearer test' },
        sessionID: 'ses_123',
        directory: '/repo/app',
        objective: 'Finish and verify the migration',
        tokenBudget: 200_000,
        providerID: 'openai',
        modelID: 'gpt-5.5',
        persistSessionGoal,
      });

      expect(writeObjectiveMock).toHaveBeenCalledWith('ses_123', 'Finish and verify the migration');
      expect(goal).toMatchObject({ objective: '', objectiveFile: true, status: 'active', tokenBudget: 200_000 });
      expect(persistSessionGoal).toHaveBeenCalledWith('ses_123', '/repo/app', goal);
      // v2 has no session-metadata route; nothing may be sent to OpenCode.
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('falls back to an inline objective when the objective file cannot be written', async () => {
    writeObjectiveMock.mockRejectedValueOnce(new Error('disk unavailable'));
    const persistSessionGoal = vi.fn(async () => undefined);

    await createSessionGoal({
      sessionID: 'ses_123',
      directory: '/repo/app',
      objective: 'Finish the migration',
      onWarning: vi.fn(),
      persistSessionGoal,
    });

    const [, , goal] = persistSessionGoal.mock.calls[0];
    expect(goal).toMatchObject({ objective: 'Finish the migration', objectiveFile: false });
  });

  it('refuses to report a goal it has nowhere to save', async () => {
    await expect(createSessionGoal({
      sessionID: 'ses_123',
      directory: '/repo/app',
      objective: 'Finish the migration',
    })).rejects.toThrow(/needs a session metadata store/);
  });

  const objective = `${'Complete the captured task. '.repeat(250)}Verify the result.`;
  const refusal = () => new SmallModelAdmissionRefusedError({
    providerID: 'captured', modelID: 'flash', source: 'session-model',
    directory: '/captured', sessionID: 'ses_captured', prompt: objective,
    signal: new AbortController().signal, attempt: 0, catalogAttempt: 0, structuredOutputAttempt: 0,
  });
  const input = () => ({
    sessionID: 'ses_captured', directory: '/captured', objective, tokenBudget: 123,
    providerID: 'captured', modelID: 'flash', onWarning: vi.fn(),
    persistSessionGoal: vi.fn(),
  });

  it('fits and saves a captured objective before activating only its owner metadata', async () => {
    const files = new Map();
    const metadata = new Map();
    const storageGate = Promise.withResolvers();
    const options = input();
    const generate = vi.fn(async () => ({ text: '  Captured completion criteria  ' }));
    const pending = createSessionGoal(options, {
      generateSmallModelText: generate,
      writeObjective: async (id, text) => {
        await storageGate.promise;
        files.set(id, text);
        return { content: text };
      },
      persistSessionGoal: async (id, _directory, goal) => {
        expect(files.get(id)).toBe('Captured completion criteria');
        metadata.set(id, goal);
      },
    });
    await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
    expect(metadata.size).toBe(0);
    storageGate.resolve();
    const goal = await pending;

    expect(generate).toHaveBeenCalledWith(expect.objectContaining({
      prompt: objective, directory: '/captured', sessionID: 'ses_captured',
      preferredProviderID: 'captured', preferredModelID: 'flash',
    }));
    expect(metadata.get('ses_captured')).toEqual(goal);
    expect(goal).toMatchObject({ objective: '', objectiveFile: true, status: 'active', tokenBudget: 123 });
    expect(writeObjectiveMock).not.toHaveBeenCalled();
    expect(generateSmallModelTextMock).not.toHaveBeenCalled();
    expect(options.persistSessionGoal).not.toHaveBeenCalled();
  });

  it.each(['generation', 'storage'])('propagates an authority refusal from %s without activation or fallback', async (stage) => {
    const error = refusal();
    const options = input();
    const store = vi.fn(async () => {
      if (stage === 'storage') throw error;
      return { content: 'criteria' };
    });
    const persistSessionGoal = vi.fn();
    await expect(createSessionGoal(options, {
      generateSmallModelText: async () => {
        if (stage === 'generation') throw error;
        return { text: 'criteria' };
      },
      writeObjective: store,
      persistSessionGoal,
    })).rejects.toBe(error);

    expect(store).toHaveBeenCalledTimes(stage === 'storage' ? 1 : 0);
    expect(persistSessionGoal).not.toHaveBeenCalled();
    expect(options.persistSessionGoal).not.toHaveBeenCalled();
    expect(options.onWarning).not.toHaveBeenCalled();
    expect(writeObjectiveMock).not.toHaveBeenCalled();
    expect(generateSmallModelTextMock).not.toHaveBeenCalled();
  });

  it.each(['generation', 'storage'])('retains the ordinary %s failure fallback within the captured owner', async (stage) => {
    const options = input();
    const persistSessionGoal = vi.fn();
    const store = vi.fn(async (_id, content) => {
      if (stage === 'storage') throw new Error('disk unavailable');
      return { content };
    });
    const goal = await createSessionGoal(options, {
      generateSmallModelText: async () => {
        if (stage === 'generation') throw Object.assign(new Error('provider failed'), { name: 'SmallModelAdmissionRefusedError' });
        return { text: 'criteria' };
      },
      writeObjective: store,
      persistSessionGoal,
    });

    expect(goal.objectiveFile).toBe(stage === 'generation');
    if (stage === 'storage') expect(goal.objective).toBe('criteria');
    else {
      const text = store.mock.calls[0][1];
      expect(text.length).toBeLessThanOrEqual(5_000);
      expect(text.startsWith('Complete the captured task.')).toBe(true);
      expect(text.endsWith('Verify the result.')).toBe(true);
    }
    expect(persistSessionGoal).toHaveBeenCalledWith('ses_captured', '/captured', goal);
    expect(options.onWarning).toHaveBeenCalledTimes(1);
    expect(writeObjectiveMock).not.toHaveBeenCalled();
    expect(generateSmallModelTextMock).not.toHaveBeenCalled();
  });

  it.each(['generateSmallModelText', 'writeObjective', 'persistSessionGoal'])('rejects missing captured %s before creating state', async (missing) => {
    const ports = {
      generateSmallModelText: vi.fn(),
      writeObjective: vi.fn(),
      persistSessionGoal: vi.fn(),
    };
    delete ports[missing];
    await expect(createSessionGoal(input(), ports)).rejects.toThrow(/preparation/);
    for (const port of Object.values(ports)) expect(port).not.toHaveBeenCalled();
    expect(writeObjectiveMock).not.toHaveBeenCalled();
    expect(generateSmallModelTextMock).not.toHaveBeenCalled();
  });

  it('builds the same goal intro with an optional budget', () => {
    expect(buildGoalIntroText(null)).toContain('Goal mode is active for this session.');
    expect(buildGoalIntroText(200_000)).toContain('A token budget of 200000 tokens applies to this goal.');
  });
});
