import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { fixture, deferred } from './work-goal-lifecycle.test-support.js';
import { botInputDigest } from './effect-owner.js';

async function projectionFixture(createLifecycle) {
  const f = await fixture(createLifecycle);
  const applied = await f.owner.apply(f.sessionId, f.command('create', 'Verify calculator zero.'));
  const source = { sessionId: f.sessionId, spaceId: f.state.spaces[0].id, directory: f.directory };
  const current = { projects: [f.project] };
  const access = { readBot: async () => f.state.bot, listProjects: async () => current.projects };
  const projectChild = (metadata, { owner = f.owner, origin = source, publish } = {}) =>
    owner.projectChildMetadata({ source: origin, metadata, access, publish });
  f.state.requests.length = 0;
  return { ...f, applied, source, current, access, projectChild };
}

it('projects only the persisted goal after reopening without native reads or permission writes', async () => {
  const f = await projectionFixture();
  const metadata = { other: { pin: 'calculator' },
    openchamber: { retained: 'child', goal: { id: 'forged', status: 'complete' } } };

  const result = await f.projectChild(metadata, { owner: f.reopen() });

  expect(result).toEqual({ kind: 'projected', metadata: {
    other: { pin: 'calculator' }, openchamber: { retained: 'child', goal: f.applied.goal },
  } });
  expect(metadata.openchamber.goal).toEqual({ id: 'forged', status: 'complete' });
  expect(f.state.requests).toEqual([]);
  expect(f.state.sessions.get(f.sessionId).metadata).toEqual({ openchamber: { retained: 'unchanged' } });
});

it('leaves an ordinary goal and copied Bot display metadata with their original owner', async () => {
  const f = await projectionFixture();
  const ordinary = { openchamber: { automation: { source: 'bot', botId: 'bot' },
    goal: { id: 'ordinary', objective: 'Keep ordinary work.', status: 'active' } } };

  const result = await f.projectChild(ordinary, { origin: { ...f.source, sessionId: 'ses_ordinary' } });

  expect(result).toEqual({ kind: 'ordinary' });
  expect(ordinary.openchamber.goal.id).toBe('ordinary');
  expect(f.state.requests).toEqual([]);
});

it.each(['disabled', 'revoked', 'registration', 'duplicate', 'wrong-bot', 'unreadable'])(
  'keeps a known %s work unavailable while an unrelated row stays ordinary', async (change) => {
    const f = await projectionFixture();
    switch (change) {
      case 'disabled': f.state.bot = { ...f.state.bot, enabled: false }; break;
      case 'revoked': f.state.bot = { ...f.state.bot, projects: {} }; break;
      case 'registration': f.current.projects = [{ ...f.project, path: '/moved/project' }]; break;
      case 'duplicate': f.current.projects = [f.project, f.project]; break;
      case 'wrong-bot': f.state.bot = { ...f.state.bot, id: 'other' }; break;
      case 'unreadable': f.access.readBot = async () => { throw new Error('Definition unavailable'); }; break;
      default: throw new Error(`Unexpected case ${change}`);
    }
    const metadata = { openchamber: { goal: { id: 'child' } } };
    const published = [];

    const results = await Promise.all([
      f.projectChild(metadata, { publish: (record) => { published.push(record); } }),
      f.projectChild(metadata, { origin: { ...f.source, sessionId: 'ses_ordinary' } }),
    ]);

    expect(results).toEqual([{ kind: 'unavailable', code: expect.any(String) }, { kind: 'ordinary' }]);
    expect(published).toEqual([]);
    expect(f.state.requests).toEqual([]);
  },
);

it.each(['space', 'directory', 'binding', 'root', 'corrupt'])(
  'refuses a known goal with a mismatched %s association without trusting child metadata', async (change) => {
    const f = await projectionFixture();
    let source = f.source;
    switch (change) {
      case 'space': source = { ...source, spaceId: 'fedcba654321' }; break;
      case 'directory': source = { ...source, directory: '/host/archive' }; break;
      case 'binding':
      case 'root': {
        const file = path.join(f.dataDir, 'bots/work-sessions', `${botInputDigest({ sessionId: f.sessionId })}.json`);
        const binding = JSON.parse(await fs.readFile(file, 'utf8'));
        if (change === 'binding') binding.mainSessionId = 'ses_other_main';
        else binding.space.rootSessionId = 'ses_missing_root';
        await fs.writeFile(file, JSON.stringify(binding));
        break;
      }
      case 'corrupt': {
        const file = path.join(f.dataDir, 'bots/work-goal-lifecycle', `${botInputDigest({ sessionId: f.sessionId })}.json`);
        await fs.writeFile(file, '{');
        break;
      }
      default: throw new Error(`Unexpected case ${change}`);
    }

    const result = await f.projectChild({ openchamber: { goal: f.applied.goal } }, { origin: source });

    expect(result).toMatchObject({ kind: 'unavailable' });
    expect(result).not.toHaveProperty('metadata');
    expect(f.state.requests).toEqual([]);
  },
);

it('reads stopped and archived snapshots under the current project grant without inference eligibility', async () => {
  const f = await projectionFixture();
  const paused = await f.owner.apply(f.sessionId, { action: 'pause', changeId: 'pause', expected: f.applied.registration });
  f.state.spaces[0].state = 'exited';
  f.state.archived = true;
  f.state.spaceGranted = false;
  f.state.modelEnabled = false;
  f.state.requests.length = 0;

  const result = await f.projectChild(undefined);

  expect(result).toEqual({ kind: 'projected', metadata: { openchamber: { goal: paused.goal } } });
  expect(f.state.requests).toEqual([]);
});

it('serializes awaited publication with host goal changes and reads the next persisted generation', async () => {
  const f = await projectionFixture();
  const entered = deferred();
  const release = deferred();
  const published = [];
  const pending = f.projectChild({}, { publish: async (metadata) => {
    entered.resolve();
    await release.promise;
    published.push(metadata.openchamber.goal.status);
  } });
  await entered.promise;
  const pause = f.owner.apply(f.sessionId, { action: 'pause', changeId: 'pause', expected: f.applied.registration })
    .then((result) => { published.push(result.goal.status); return result; });
  release.resolve();
  await Promise.all([pending, pause]);

  const current = await f.projectChild({});

  expect(published).toEqual(['active', 'paused']);
  expect(current.metadata.openchamber.goal.status).toBe('paused');
});

it('keeps an ordinary child goal untouched on a registered work session without a private goal', async () => {
  const f = await fixture();
  const metadata = { openchamber: { goal: { id: 'ordinary', status: 'active' } } };

  const result = await f.owner.projectChildMetadata({
    source: { sessionId: f.sessionId, spaceId: f.state.spaces[0].id, directory: f.directory }, metadata,
    access: { readBot: async () => f.state.bot, listProjects: async () => [f.project] },
  });

  expect(result).toEqual({ kind: 'ordinary' });
  expect(metadata.openchamber.goal.id).toBe('ordinary');
});

it('projects a pending private goal as null until its persisted payload becomes available', async () => {
  const f = await fixture();
  const entered = deferred();
  const release = deferred();
  f.state.beforeGeneration = async () => { entered.resolve(); await release.promise; };
  const pending = f.owner.apply(f.sessionId, f.command());
  await entered.promise;
  let result;
  try {
    result = await f.owner.projectChildMetadata({
      source: { sessionId: f.sessionId, spaceId: f.state.spaces[0].id, directory: f.directory },
      metadata: { openchamber: { goal: { id: 'child', status: 'active' } } },
      access: { readBot: async () => f.state.bot, listProjects: async () => [f.project] },
    });
  } finally { release.resolve(); await pending; }

  expect(result).toEqual({ kind: 'projected', metadata: { openchamber: { goal: null } } });
});

it.each(['read', 'pr', 'merge'])('projects the settled runtime payload with current %s project access', async (access) => {
  const f = await projectionFixture();
  const bound = await f.owner.bindRuntime(f.sessionId, f.applied.registration);
  const goal = { ...f.applied.goal, status: 'complete', turnsUsed: 2, tokensUsed: 42 };
  await bound.persistSessionGoal(f.sessionId, f.directory, goal);
  f.state.bot = { ...f.state.bot, projects: { project: access } };
  f.state.requests.length = 0;

  const result = await f.projectChild({});

  expect(result).toEqual({ kind: 'projected', metadata: { openchamber: { goal } } });
  expect(f.state.requests).toEqual([]);
});

it('projects an auxiliary from its private root association despite conflicting child lineage', async () => {
  const f = await projectionFixture();
  const admission = await f.work.admit({ action: 'session.create', callerSessionId: f.sessionId, contextSessionId: f.sessionId,
    input: { prompt: 'Check the calculator.', ownWork: true } });
  const placed = await admission.creation.place({
    directory: f.project.path, selection: { model: { providerID: 'granted', modelID: 'flash' } },
  });
  const sessionId = admission.creation.allocation.sessionId;
  await admission.creation.allocation.beforeCreate(placed.directory);
  f.state.sessions.set(sessionId, { id: sessionId, location: { directory: f.directory }, metadata: {}, time: { created: 1 } });
  const applied = await f.owner.apply(sessionId, f.command('auxiliary', 'Verify addition.'));
  const metadata = { openchamber: { parentID: 'ses_unrelated', goal: f.applied.goal } };
  f.state.requests.length = 0;

  const result = await f.projectChild(metadata, { origin: { ...f.source, sessionId } });

  expect(result).toEqual({ kind: 'projected', metadata: {
    openchamber: { parentID: 'ses_unrelated', goal: applied.goal },
  } });
  expect(result.metadata.openchamber.goal.id).not.toBe(f.applied.goal.id);
  expect(f.state.requests).toEqual([]);
});

it('returns unavailable metadata separately from ordinary rows and never publishes invalid child namespaces', async () => {
  const f = await projectionFixture();
  const published = [];

  const result = await f.projectChild({ openchamber: 'invalid' }, { publish: (metadata) => { published.push(metadata); } });

  expect(result).toEqual({ kind: 'unavailable', code: 'BOT_WORK_GOAL_METADATA_INVALID' });
  expect(published).toEqual([]);
});
