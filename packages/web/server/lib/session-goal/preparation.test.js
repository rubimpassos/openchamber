import fs from 'node:fs/promises';
import path from 'node:path';
import { OpenCode } from '@opencode/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSmallModelBackend, SmallModelAdmissionRefusedError } from '../small-model/index.js';
import { createSessionGoal } from './create.js';
import { readObjective } from './objectives.js';

let root;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(process.env.OPENCHAMBER_DATA_DIR, 'captured-goal-'));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('host inference must not run'); }));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

const setup = (admitGeneration) => {
  const sends = [];
  const attempts = [];
  const directory = '/captured';
  const client = OpenCode.make({
    baseUrl: 'http://captured.invalid',
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const route = new URL(request.url).pathname;
      let data;
      switch (route) {
        case '/api/agent/title': data = { model: null }; break;
        case '/api/experimental/generate/text':
          sends.push(await request.json());
          data = { text: 'Verify the captured result.' };
          break;
        default: throw new Error(`Unexpected captured route ${route}`);
      }
      return Response.json({ location: { directory }, data });
    },
  });
  const backend = createSmallModelBackend({
    client, directory,
    readSettings: () => ({}),
    readModelInfos: async () => [{
      id: 'flash', providerID: 'captured', enabled: true,
      limit: { context: 16_000, output: 4_000 },
    }],
    admitGeneration: async (attempt) => {
      attempts.push(attempt);
      return admitGeneration(attempt);
    },
  });
  let metadata;
  const prepare = () => createSessionGoal({
    sessionID: 'ses_captured_preparation', directory,
    objective: 'Finish the captured task. '.repeat(250),
    providerID: 'captured', modelID: 'flash',
  }, {
    generateSmallModelText: backend.generateSmallModelText,
    writeObjective: async (id, content) => {
      await fs.writeFile(path.join(root, `${id}.md`), content, 'utf8');
      return { content };
    },
    persistSessionGoal: async (id, _directory, goal) => {
      expect(await fs.readFile(path.join(root, `${id}.md`), 'utf8')).toBe('Verify the captured result.');
      metadata = goal;
    },
  });
  return { prepare, sends, attempts, metadata: () => metadata };
};

it('distills and persists a long objective exclusively through the captured backend and owner', async () => {
  const test = setup(async () => ({ kind: 'admitted' }));
  const goal = await test.prepare();

  expect(test.sends).toHaveLength(1);
  expect(test.attempts[0]).toMatchObject({
    sessionID: 'ses_captured_preparation', directory: '/captured',
    providerID: 'captured', modelID: 'flash',
  });
  expect(test.metadata()).toEqual(goal);
  expect(goal).toMatchObject({ status: 'active', objectiveFile: true, objective: '' });
  expect(await readObjective('ses_captured_preparation')).toBeNull();
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

it('leaves no objective file or metadata when the captured generation owner refuses', async () => {
  const test = setup(async () => ({ kind: 'refused' }));
  await expect(test.prepare()).rejects.toBeInstanceOf(SmallModelAdmissionRefusedError);

  expect(test.attempts).toHaveLength(1);
  expect(test.sends).toEqual([]);
  expect(await fs.readdir(root)).toEqual([]);
  expect(test.metadata()).toBeUndefined();
  expect(await readObjective('ses_captured_preparation')).toBeNull();
  expect(globalThis.fetch).not.toHaveBeenCalled();
});
