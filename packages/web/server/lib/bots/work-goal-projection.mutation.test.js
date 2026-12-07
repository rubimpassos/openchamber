import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { fixture } from './work-goal-lifecycle.test-support.js';
import { createBotWorkGoalLifecycle } from './work-goal-lifecycle.js';
import { mutationModule } from './native-work-correction.test-support.js';
import { botInputDigest } from './effect-owner.js';

const copies = [];
afterEach(async () => {
  await Promise.all(copies.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

async function mutant(mutation) {
  const directory = await fs.mkdtemp('/tmp/opencode/work-goal-projection-proof-');
  copies.push(directory);
  const owner = path.join(directory, 'owner');
  const lifecycle = path.join(directory, 'lifecycle');
  await Promise.all([fs.mkdir(owner), fs.mkdir(lifecycle)]);
  await mutationModule(owner, { ...mutation, module: './work-goal-owner.ts' });
  return (await mutationModule(lifecycle, {
    module: './work-goal-lifecycle.ts', name: 'disposable read-only goal projection',
    from: "'./work-goal-owner.js'",
    to: JSON.stringify(pathToFileURL(path.join(owner, 'correction-mutant.mjs')).href),
  })).createBotWorkGoalLifecycle;
}

async function refuses(create, change) {
  const f = await fixture(create);
  await f.owner.apply(f.sessionId, f.command('create', 'Verify calculator zero.'));
  let source = { sessionId: f.sessionId, spaceId: f.state.spaces[0].id, directory: f.directory };
  let projects = [f.project];
  switch (change) {
    case 'grant': f.state.bot = { ...f.state.bot, projects: {} }; break;
    case 'source': source = { ...source, directory: '/host/unrelated' }; break;
    case 'registration': projects = [{ ...f.project, path: '/moved/project' }]; break;
    case 'association': {
      const file = path.join(f.dataDir, 'bots/work-sessions', `${botInputDigest({ sessionId: f.sessionId })}.json`);
      const binding = JSON.parse(await fs.readFile(file, 'utf8'));
      binding.parentSessionId = 'ses_other_main';
      await fs.writeFile(file, JSON.stringify(binding));
      break;
    }
    default: throw new Error(`Unexpected proof ${change}`);
  }
  const published = [];

  const result = await f.owner.projectChildMetadata({
    source, metadata: { openchamber: { goal: { id: 'child' } } },
    access: { readBot: async () => f.state.bot, listProjects: async () => projects },
    publish: (metadata) => { published.push(metadata); },
  });

  expect(result.kind).toBe('unavailable');
  expect(published).toEqual([]);
}

it.each([
  ['grant', {
    from: 'if (!bot.enabled || !Object.hasOwn(bot.projects, capture.projectId)) {',
    to: 'if (false) {',
  }],
  ['source', {
    from: ' || capture.directory !== source.directory',
    to: '',
  }],
  ['registration', {
    from: "if (projects.length !== 1 || projects[0]?.path !== capture.hostDirectory) {",
    to: 'if (false) {',
  }],
  ['association', {
    from: " || root.parentSessionId !== root.mainSessionId",
    to: '',
  }],
])('the read projection proof detects removal of %s admission', async (change, mutation) => {
  await expect(refuses(await mutant({ ...mutation, name: change }), change)).rejects.toMatchObject({ name: 'AssertionError' });
  await refuses(createBotWorkGoalLifecycle, change);
});
