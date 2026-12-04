import { afterEach, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { productionFixture } from './production.test-support.js';
import { loadCheckoutModules } from './production-worktree-module.test-support.js';
import { botGit } from './production-git.js';

let fixture;
afterEach(async () => { await fixture?.close(); fixture = null; });

test('creates the owned checkout when loaded from disposable emitted modules', async () => {
  // Given
  const f = fixture = await productionFixture();
  const { worktrees: emitted } = await loadCheckoutModules(path.join(f.dataDir, 'emitted-worktrees'));
  const worktrees = emitted.createProductionBotWorktrees({ dataDir: f.dataDir, context: f.context, readItem: async () => f.item });

  // When
  const checkout = await worktrees.create(f.request);

  // Then
  expect(checkout).toEqual({ directory: path.join(f.dataDir, 'bot-worktrees', createHash('sha256').update(`${f.project.id}\0${f.item.id}`).digest('hex')),
    branch: 'bot/item-1', baseBranch: 'main', baseSha: f.base });
});

const nativeRequest = (f) => ({ project: f.project,
  owner: { kind: 'native-session', botId: f.bot.id, sessionId: f.item.id } });
const nativeFile = (f) => path.join(f.dataDir, 'bot-worktrees', 'native',
  `${createHash('sha256').update(f.item.id).digest('hex')}.json`);
const nativeOwner = async (f) => (await loadCheckoutModules(path.join(f.dataDir, 'emitted-native'))).owner.createNativeCheckoutOwner(f.dataDir);

test('native session creation, concurrent replay and restart preserve legacy ownership and a dirty primary checkout', async () => {
  const f = fixture = await productionFixture();
  const legacy = await f.makeWorktrees().create(f.request);
  const legacyFile = path.join(f.dataDir, 'bot-worktrees',
    `${createHash('sha256').update(`${f.project.id}\0${f.item.id}`).digest('hex')}.json`);
  const savedLegacy = await fs.readFile(legacyFile, 'utf8');
  await fs.writeFile(path.join(f.directory, 'old.js'), 'staged user work\n');
  await botGit(f.directory, ['add', 'old.js']);
  await fs.writeFile(path.join(f.directory, 'old.js'), 'unstaged user work\n');
  await fs.writeFile(path.join(f.directory, 'user-work'), 'untracked user work\n');
  const before = await botGit(f.directory, ['status', '--porcelain=v1', '-z']);
  const index = await fs.readFile(path.join(f.directory, '.git', 'index'));
  const config = await fs.readFile(path.join(f.directory, '.git', 'config'));
  const owner = await nativeOwner(f);
  const request = nativeRequest(f);
  expect(await owner.resolve(request)).toBeNull();
  f.state.requests.length = 0;

  const [checkout, replay] = await Promise.all([owner.create(request), (await nativeOwner(f)).create(request)]);

  expect(checkout).toEqual(replay);
  expect(checkout).toMatchObject({ owner: request.owner, projectId: f.project.id, projectPath: f.directory,
    baseBranch: 'main', baseSha: f.base, state: 'ready', identityId: 'local' });
  expect(checkout.directory).not.toBe(legacy.directory);
  expect(checkout.branch).not.toBe(legacy.branch);
  expect(await fs.readFile(path.join(checkout.directory, 'old.js'), 'utf8')).toBe('export const value = 1;\n');
  expect((await botGit(checkout.directory, ['status', '--porcelain=v1'])).trim()).toBe('');
  expect(await (await nativeOwner(f)).resolve(request)).toEqual(checkout);
  expect(await fs.readFile(legacyFile, 'utf8')).toBe(savedLegacy);
  expect(await f.makeWorktrees().create(f.request)).toEqual(legacy);
  expect(await botGit(f.directory, ['status', '--porcelain=v1', '-z'])).toBe(before);
  expect(await fs.readFile(path.join(f.directory, '.git', 'index'))).toEqual(index);
  expect(await fs.readFile(path.join(f.directory, '.git', 'config'))).toEqual(config);
  expect((await botGit(f.directory, ['rev-parse', 'HEAD'])).trim()).toBe(f.base);
  expect((await botGit(f.directory, ['symbolic-ref', 'HEAD'])).trim()).toBe('refs/heads/main');
  expect(await fs.readFile(path.join(f.directory, 'old.js'), 'utf8')).toBe('unstaged user work\n');
  expect(await fs.readFile(path.join(f.directory, 'user-work'), 'utf8')).toBe('untracked user work\n');
  expect((await fs.stat(nativeFile(f))).mode & 0o777).toBe(0o600);
  expect(f.state.requests).toEqual([]);
});

test('a native session cannot rebind its checkout to another bot, project or project path', async () => {
  const f = fixture = await productionFixture();
  const owner = await nativeOwner(f);
  const request = nativeRequest(f);
  const checkout = await owner.create(request);
  const saved = await fs.readFile(nativeFile(f), 'utf8');
  for (const changed of [
    { ...request, owner: { ...request.owner, botId: 'another-bot' } },
    { ...request, project: { ...request.project, id: 'another-project' } },
    { ...request, project: { ...request.project, path: checkout.directory } },
  ]) {
    await expect(owner.create(changed)).rejects.toMatchObject({ code: 'BOT_WORKTREE_OWNERSHIP' });
    await expect(owner.resolve(changed)).rejects.toMatchObject({ code: 'BOT_WORKTREE_OWNERSHIP' });
  }
  const sibling = { ...request, owner: { ...request.owner, sessionId: 'ses_sibling' } };
  const other = await owner.create(sibling);
  expect(other.directory).not.toBe(checkout.directory);
  expect(other.branch).not.toBe(checkout.branch);
  expect(await owner.resolve(request)).toEqual(checkout);
  expect(await fs.readFile(nativeFile(f), 'utf8')).toBe(saved);
});

test('native resolution refuses changed repository and inode bindings, malformed records and a missing checkout', async () => {
  const f = fixture = await productionFixture();
  const owner = await nativeOwner(f);
  const request = nativeRequest(f);
  const checkout = await owner.create(request);
  const file = nativeFile(f);
  const saved = await fs.readFile(file, 'utf8');
  const record = JSON.parse(saved);
  for (const change of [{ repositoryId: 'repo_other' }, { directoryIdentity: 'other' }, { gitIdentity: 'other' },
    { directory: f.directory }, { gitDirectory: path.join(f.directory, '.git') }, { branch: 'main' }]) {
    await fs.writeFile(file, JSON.stringify({ ...record, ...change }));
    await expect(owner.resolve(request)).rejects.toMatchObject({ code: 'BOT_WORKTREE_OWNERSHIP' });
  }
  await fs.writeFile(file, '{');
  await expect(owner.resolve(request)).rejects.toThrow();
  await fs.writeFile(file, saved);
  const backPointer = path.join(checkout.gitDirectory, 'gitdir');
  const originalPointer = await fs.readFile(backPointer, 'utf8');
  await fs.writeFile(backPointer, path.join(f.root, 'moved-checkout', '.git'));
  await expect(owner.resolve(request)).rejects.toMatchObject({ code: 'BOT_WORKTREE_OWNERSHIP' });
  await fs.writeFile(backPointer, originalPointer);
  await botGit(checkout.directory, ['branch', '-m', 'renamed-native']);
  await expect(owner.resolve(request)).rejects.toMatchObject({ code: 'BOT_WORKTREE_OWNERSHIP' });
  await fs.rename(checkout.directory, `${checkout.directory}-retained`);
  await expect(owner.create(request)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await fs.readFile(file, 'utf8')).toBe(saved);
});

test('native creation retains preexisting paths and branches without claiming them', async () => {
  const f = fixture = await productionFixture();
  const owner = await nativeOwner(f);
  const request = nativeRequest(f);
  const directory = nativeFile(f).slice(0, -5);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'keep'), 'existing local data');

  await expect(owner.create(request)).rejects.toMatchObject({ code: 'BOT_WORKTREE_UNOWNED' });

  expect(await fs.readFile(path.join(directory, 'keep'), 'utf8')).toBe('existing local data');
  expect(await owner.resolve(request)).toBeNull();
  await fs.rename(directory, `${directory}-retained`);
  const branch = `bot-native/${createHash('sha256').update(request.owner.sessionId).digest('hex')}`;
  await botGit(f.directory, ['branch', branch]);
  await expect(owner.create(request)).rejects.toMatchObject({ code: 'BOT_WORKTREE_UNOWNED' });
  expect(await owner.resolve(request)).toBeNull();
  expect((await botGit(f.directory, ['rev-parse', `refs/heads/${branch}`])).trim()).toBe(f.base);
});

test('an interrupted native ready write retains its preparing binding and checkout without replaying materialization', async () => {
  const f = fixture = await productionFixture();
  const owner = await nativeOwner(f);
  const request = nativeRequest(f);
  const rename = fs.rename.bind(fs);
  const interrupted = spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to === nativeFile(f) && JSON.parse(await fs.readFile(from, 'utf8')).state === 'ready') {
      throw Object.assign(new Error('Interrupted native ready write'), { code: 'EIO' });
    }
    return rename(from, to);
  });
  try {
    await expect(owner.create(request)).rejects.toMatchObject({ code: 'EIO' });
  } finally { interrupted.mockRestore(); }
  const saved = await fs.readFile(nativeFile(f), 'utf8');
  const record = JSON.parse(saved);
  expect(record.state).toBe('preparing');
  expect(await fs.readFile(path.join(record.directory, 'old.js'), 'utf8')).toBe('export const value = 1;\n');
  await fs.writeFile(path.join(record.directory, 'keep'), 'retained work after interruption');
  await expect((await nativeOwner(f)).create(request)).rejects.toMatchObject({ code: 'BOT_WORKTREE_CREATE_UNSETTLED' });
  await expect(owner.resolve(request)).rejects.toMatchObject({ code: 'BOT_WORKTREE_CREATE_UNSETTLED' });
  expect(await fs.readFile(path.join(record.directory, 'keep'), 'utf8')).toBe('retained work after interruption');
  expect(await fs.readFile(nativeFile(f), 'utf8')).toBe(saved);
  expect((await fs.readdir(path.dirname(nativeFile(f)))).filter((name) => name.endsWith('.tmp') || name.endsWith('.lock'))).toEqual([]);
});

test('a failed initial native owner write leaves creation safely retryable', async () => {
  const f = fixture = await productionFixture();
  const owner = await nativeOwner(f);
  const request = nativeRequest(f);
  const rename = fs.rename.bind(fs);
  const interrupted = spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to === nativeFile(f)) throw Object.assign(new Error('Interrupted native preparation'), { code: 'EIO' });
    return rename(from, to);
  });
  try {
    await expect(owner.create(request)).rejects.toMatchObject({ code: 'EIO' });
  } finally { interrupted.mockRestore(); }
  expect(await owner.resolve(request)).toBeNull();
  expect(await fs.readdir(path.dirname(nativeFile(f)))).toEqual([]);
  expect((await botGit(f.directory, ['worktree', 'list', '--porcelain'])).match(/^worktree /gm)).toHaveLength(1);
  expect((await owner.create(request)).baseSha).toBe(f.base);
});

for (const ignored of [false, true]) {
  test(`native materialization refuses arriving ${ignored ? 'ignored' : 'untracked'} data and retains the unfinished checkout`, async () => {
    const f = fixture = await productionFixture();
    if (ignored) await fs.writeFile(path.join(f.directory, '.git', 'info', 'exclude'), 'old.js\n');
    const owner = await nativeOwner(f);
    const request = nativeRequest(f);
    const primaryIndex = await fs.readFile(path.join(f.directory, '.git', 'index'));
    const rename = fs.rename.bind(fs);
    const arrival = spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (to === nativeFile(f)) {
        const record = JSON.parse(await fs.readFile(from, 'utf8'));
        if (record.state === 'preparing' && record.directoryIdentity) {
          await fs.writeFile(path.join(record.directory, 'old.js'), 'arriving local data\n');
        }
      }
      return rename(from, to);
    });
    try {
      await expect(owner.create(request)).rejects.toMatchObject({ code: 'BOT_GIT_LOCAL_FAILED' });
    } finally { arrival.mockRestore(); }
    const saved = await fs.readFile(nativeFile(f), 'utf8');
    const record = JSON.parse(saved);
    expect(record.state).toBe('preparing');
    expect(await fs.readFile(path.join(record.directory, 'old.js'), 'utf8')).toBe('arriving local data\n');
    await expect((await nativeOwner(f)).create(request)).rejects.toMatchObject({ code: 'BOT_WORKTREE_CREATE_UNSETTLED' });
    expect(await fs.readFile(nativeFile(f), 'utf8')).toBe(saved);
    expect(await fs.readFile(path.join(f.directory, '.git', 'index'))).toEqual(primaryIndex);
    expect(await fs.readFile(path.join(f.directory, 'old.js'), 'utf8')).toBe('export const value = 1;\n');
  });
}

test('native creation preserves local gitlinks without populating or fetching submodules', async () => {
  const f = fixture = await productionFixture();
  await fs.writeFile(path.join(f.directory, '.gitmodules'),
    '[submodule "dependency"]\n\tpath = dependency\n\turl = https://example.invalid/dependency.git\n');
  await botGit(f.directory, ['add', '.gitmodules']);
  await botGit(f.directory, ['update-index', '--add', '--cacheinfo', `160000,${f.base},dependency`]);
  await botGit(f.directory, ['commit', '-m', 'Local gitlink base']);
  const base = (await botGit(f.directory, ['rev-parse', 'HEAD'])).trim();
  const index = await fs.readFile(path.join(f.directory, '.git', 'index'));
  const owner = await nativeOwner(f);
  const request = nativeRequest(f);

  const checkout = await owner.create(request);

  expect(checkout.baseSha).toBe(base);
  expect((await botGit(checkout.directory, ['ls-files', '--stage', '--', 'dependency'])).trim())
    .toBe(`160000 ${f.base} 0\tdependency`);
  expect(await fs.readdir(path.join(checkout.directory, 'dependency'))).toEqual([]);
  expect((await botGit(checkout.directory, ['status', '--porcelain=v1'])).trim()).toBe('');
  expect(await owner.resolve(request)).toEqual(checkout);
  expect(await fs.readFile(path.join(f.directory, '.git', 'index'))).toEqual(index);
  expect(f.state.requests).toEqual([]);
});
