import { afterEach, expect, test } from 'vitest';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createNativeCheckoutOwner } from './production-worktree-owner.js';
import { createProductionBotWorktrees } from './production-worktrees.js';
import { botGit } from './production-git.js';

let fixture;
afterEach(async () => { await fixture?.close(); fixture = undefined; });

async function commitFiles(directory, files, message) {
  for (const [name, content] of Object.entries(files)) await fs.writeFile(path.join(directory, name), content);
  await botGit(directory, ['add', '.']);
  await botGit(directory, ['commit', '-m', message]);
  return (await botGit(directory, ['rev-parse', 'HEAD'])).trim();
}

async function inspectionFixture() {
  const root = await fs.mkdtemp('/tmp/opencode/native-inspection-');
  const directory = path.join(root, 'repository');
  const dataDir = path.join(root, 'data');
  await fs.mkdir(directory);
  await botGit(directory, ['init', '--initial-branch=main', '--quiet']);
  await botGit(directory, ['config', 'user.name', 'Inspection fixture']);
  await botGit(directory, ['config', 'user.email', 'fixture@example.test']);
  await botGit(directory, ['config', 'commit.gpgsign', 'false']);
  const base = await commitFiles(directory, { 'old.js': 'export const value = 1;\n' }, 'Initial fixture');
  await botGit(directory, ['remote', 'add', 'origin', 'https://github.com/fixture/inspection.git']);
  const project = { id: 'inspection-project', path: directory };
  const bot = { id: 'inspection-bot', identity: {} };
  const item = { id: 'inspection-item', botId: bot.id };
  const request = { project, bot, item, key: `${item.id}:worktree` };
  const nativeRequest = { project, owner: { kind: 'native-session', botId: bot.id, sessionId: 'native-inspection' } };
  const owner = createNativeCheckoutOwner(dataDir);
  const admission = { readSettings: () => ({ projects: [project] }), assertCurrent: async () => {} };
  const file = path.join(dataDir, 'bot-worktrees', 'native',
    `${createHash('sha256').update(nativeRequest.owner.sessionId).digest('hex')}.json`);
  const providerUnavailable = async () => { throw new Error('Local fixture must not contact a provider'); };
  return { directory, dataDir, base, project, bot, request, nativeRequest, owner, admission, file,
    makeWorktrees: () => createProductionBotWorktrees({ dataDir,
      context: { github: providerUnavailable, author: providerUnavailable }, readItem: async () => item }),
    close: () => fs.rm(root, { recursive: true, force: true }) };
}

test('reads separate test and fix candidates from the verified native checkout original base', async () => {
  const f = fixture = await inspectionFixture();
  const { owner, nativeRequest: request } = f;
  const checkout = await owner.create(request);
  const testSha = await commitFiles(checkout.directory, {
    'value.test.js': 'throw new Error("regression fixture is never executed");\n',
  }, 'Regression test');
  const fixSha = await commitFiles(checkout.directory, { 'old.js': 'export const value = 2;\n' }, 'Fix value');
  await commitFiles(f.directory, { 'primary-only.js': 'unrelated primary advance\n' }, 'Advance primary');
  let queuedResolve;
  let resolved = false;
  const admission = { ...f.admission, assertCurrent: async (current) => {
    expect(current).toEqual(request);
    expect([current, current.project, current.owner].every(Object.isFrozen)).toBe(true);
    expect(resolved).toBe(false);
    queuedResolve ??= owner.resolve(current).then((value) => { resolved = true; return value; });
  } };

  const snapshot = await owner.inspect(request, admission);
  expect(await queuedResolve).toEqual(checkout);

  expect(snapshot).toMatchObject({ baseSha: f.base, baseBranch: 'main', headSha: fixSha,
    remoteSha: null, testSha, fixSha, testFiles: ['value.test.js'],
    changes: [{ oldPath: 'old.js', newPath: 'old.js' }, { newPath: 'value.test.js' }] });
  expect(snapshot.diff).toContain('+export const value = 2;');
  expect(snapshot.diff).not.toContain('primary-only.js');
  expect(await fs.readFile(path.join(checkout.directory, 'value.test.js'), 'utf8'))
    .toBe('throw new Error("regression fixture is never executed");\n');
});

test('omits test and fix candidates when the fix modifies the regression file', async () => {
  const f = fixture = await inspectionFixture();
  const { owner, nativeRequest: request } = f;
  const binding = await owner.create(request);
  await commitFiles(binding.directory, { 'value.test.js': 'original regression\n' }, 'Regression test');
  const fixSha = await commitFiles(binding.directory,
    { 'value.test.js': 'changed regression\n', 'old.js': 'fixed value\n' }, 'Fix and change regression');

  const snapshot = await owner.inspect(request, f.admission);

  expect(snapshot.headSha).toBe(fixSha);
  expect(snapshot).not.toHaveProperty('testSha');
  expect(snapshot).not.toHaveProperty('fixSha');
  expect(snapshot).not.toHaveProperty('testFiles');
});

test('omits a deletion-only regression that leaves no test to run', async () => {
  const f = fixture = await inspectionFixture();
  await commitFiles(f.directory, { 'value.test.js': 'calculator regression\n' }, 'Existing calculator test');
  const checkout = await f.owner.create(f.nativeRequest);
  await fs.rm(path.join(checkout.directory, 'value.test.js'));
  await commitFiles(checkout.directory, {}, 'Remove calculator test');
  await commitFiles(checkout.directory, { 'old.js': 'export const value = 2;\n' }, 'Change calculator');

  const snapshot = await f.owner.inspect(f.nativeRequest, f.admission);

  expect(snapshot).not.toHaveProperty('testSha');
  expect(snapshot).not.toHaveProperty('fixSha');
  expect(snapshot).not.toHaveProperty('testFiles');
});

test('legacy inspection retains its exact snapshot shape and dirty checkout refusal', async () => {
  const f = fixture = await inspectionFixture();
  const request = f.request;
  const worktrees = f.makeWorktrees();
  const checkout = await worktrees.create(request);
  const testSha = await commitFiles(checkout.directory, { 'value.test.js': 'regression\n' }, 'Regression test');
  const fixSha = await commitFiles(checkout.directory, { 'old.js': 'fixed value\n' }, 'Fix value');
  const diff = await botGit(checkout.directory,
    ['diff', '--no-ext-diff', '--no-textconv', '--binary', f.base, fixSha, '--']);

  const snapshot = await worktrees.inspect(request);

  expect(snapshot).toEqual({ baseSha: f.base, headSha: fixSha, baseBranch: 'main', remoteSha: null,
    changes: [{ oldPath: 'old.js', newPath: 'old.js' }, { newPath: 'value.test.js' }],
    diff, testSha, fixSha, testFiles: ['value.test.js'] });
  await fs.writeFile(path.join(checkout.directory, 'value.test.js'), 'uncommitted regression change\n');
  await expect(worktrees.inspect(request)).rejects.toMatchObject({ code: 'BOT_WORKTREE_DIRTY' });
});

test.each(['initial', 'final'])('refuses %s current application admission without returning evidence', async (phase) => {
  const f = fixture = await inspectionFixture();
  const checkout = await f.owner.create(f.nativeRequest);
  const denied = new Error('Current native session access denied');
  let attempts = 0;
  const admission = { ...f.admission, assertCurrent: async () => {
    if (++attempts === (phase === 'initial' ? 1 : 2)) throw denied;
  } };

  await expect(f.owner.inspect(f.nativeRequest, admission)).rejects.toBe(denied);

  expect(await f.owner.resolve(f.nativeRequest)).toEqual(checkout);
});

test.each(['unregistered', 'project', 'bot', 'missing'])('refuses %s native ownership', async (change) => {
  const f = fixture = await inspectionFixture();
  await f.owner.create(f.nativeRequest);
  const request = { ...f.nativeRequest,
    project: { ...f.project, id: change === 'project' ? 'another-project' : f.project.id },
    owner: { ...f.nativeRequest.owner,
      botId: change === 'bot' ? 'another-bot' : f.bot.id,
      sessionId: change === 'missing' ? 'missing-session' : f.nativeRequest.owner.sessionId } };
  const admission = { ...f.admission,
    readSettings: () => ({ projects: change === 'unregistered' ? [] : [f.project] }) };

  await expect(f.owner.inspect(request, admission)).rejects.toMatchObject({
    code: change === 'unregistered' ? 'agent_project_unregistered' : 'BOT_WORKTREE_OWNERSHIP',
  });
});

test.each(['preparing', 'adopting'])('refuses an incomplete %s native checkout', async (state) => {
  const f = fixture = await inspectionFixture();
  const checkout = await f.owner.create(f.nativeRequest);
  const record = { ...checkout, state };
  if (state === 'adopting') record.adoption = { fromSha: f.base, resultSha: f.base,
    resultRef: 'refs/openchamber/spaces/abcdef123456/result', association: { spaceId: 'abcdef123456',
      source: { kind: 'native-bot-checkout', projectDirectory: f.directory, projectId: f.project.id,
        botId: f.bot.id, sessionId: f.nativeRequest.owner.sessionId } } };
  await fs.writeFile(f.file, JSON.stringify(record));

  await expect(f.owner.inspect(f.nativeRequest, f.admission))
    .rejects.toMatchObject({ code: 'BOT_WORKTREE_CREATE_UNSETTLED' });
});

test.each(['unstaged', 'staged', 'untracked', 'ignored', 'assume-unchanged', 'skip-worktree'])
  ('refuses native inspection with %s local state', async (state) => {
    const f = fixture = await inspectionFixture();
    const checkout = await f.owner.create(f.nativeRequest);
    if (state === 'ignored') {
      await commitFiles(checkout.directory, { '.gitignore': 'local-output\n' }, 'Ignore fixture output');
      await fs.writeFile(path.join(checkout.directory, 'local-output'), 'retained local data\n');
    } else if (state === 'untracked') {
      await fs.writeFile(path.join(checkout.directory, 'local-work'), 'retained local data\n');
    } else if (state === 'assume-unchanged' || state === 'skip-worktree') {
      await botGit(checkout.directory, ['update-index', `--${state}`, 'old.js']);
    } else {
      await fs.writeFile(path.join(checkout.directory, 'old.js'), 'local changes\n');
      if (state === 'staged') await botGit(checkout.directory, ['add', 'old.js']);
    }

    await expect(f.owner.inspect(f.nativeRequest, f.admission)).rejects.toMatchObject({
      code: state === 'assume-unchanged' || state === 'skip-worktree' ? 'BOT_ISOLATED_INDEX_FLAGS' : 'BOT_WORKTREE_DIRTY',
    });
  });

test.each(['head', 'dirty', 'ownership', 'registration'])('refuses %s changes during native inspection', async (change) => {
  const f = fixture = await inspectionFixture();
  const checkout = await f.owner.create(f.nativeRequest);
  let attempts = 0;
  let projects = [f.project];
  const admission = { readSettings: () => ({ projects }), assertCurrent: async () => {
    if (++attempts !== 2) return;
    switch (change) {
      case 'head': await commitFiles(checkout.directory, { 'old.js': 'side advance\n' }, 'Side advancement'); break;
      case 'dirty': await fs.writeFile(path.join(checkout.directory, 'old.js'), 'arriving local work\n'); break;
      case 'ownership': await botGit(checkout.directory, ['branch', '-m', 'renamed-native']); break;
      case 'registration': projects = []; break;
      default: throw new Error(`Unexpected fixture change: ${change}`);
    }
  } };
  const codes = { head: 'BOT_GIT_HEAD_CHANGED', dirty: 'BOT_WORKTREE_DIRTY',
    ownership: 'BOT_WORKTREE_OWNERSHIP', registration: 'agent_project_unregistered' };

  await expect(f.owner.inspect(f.nativeRequest, admission)).rejects.toMatchObject({ code: codes[change] });
});
