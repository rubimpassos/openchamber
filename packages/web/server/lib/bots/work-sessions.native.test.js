import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createWorkFixture } from './work-sessions.test-support.js';
import { createNativeCheckoutOwner } from './production-worktree-owner.js';
import { botGit } from './production-git.js';
import { createBotWorkSpacePlacement } from './work-space-placement.js';

const fixtures = [];
afterEach(async () => { for (const fixture of fixtures.splice(0)) await fixture.close(); });
async function fixture() {
  const value = await createWorkFixture({ isolated: true, withSpace: true });
  fixtures.push(value);
  return value;
}
async function open(f, projectId = 'beta') {
  const main = (await f.chats.ensureMain('bot')).session;
  const work = await f.call(main.sessionId, 'session.create', { projectId, prompt: 'Review the project.' });
  await f.complete(work.sessionId, 'Project reviewed.', main.sessionId);
  return work;
}
const nativeRoot = (f) => path.join(f.root, 'bot-worktrees', 'native');

it.each(['pr', 'merge'])('copies the owned local base for %s roots and retains its source for auxiliaries after restart', async (access) => {
  const f = await fixture();
  const project = f.projects.find(({ id }) => id === 'beta');
  await f.editBot({ projects: { beta: access } });

  const work = await open(f);
  const owner = { kind: 'native-session', botId: 'bot', sessionId: work.sessionId };
  const checkout = await createNativeCheckoutOwner(f.root).resolve({ project, owner });
  expect(checkout).toMatchObject({ owner, projectId: 'beta', projectPath: project.path, baseBranch: 'main' });
  expect(await fs.readFile(path.join(checkout.directory, 'base.txt'), 'utf8')).toBe('default branch\n');
  expect(await botGit(checkout.directory, ['rev-parse', 'HEAD'])).toBe(await botGit(project.path, ['rev-parse', 'main']));
  expect(await fs.readFile(path.join(project.path, 'base.txt'), 'utf8')).toBe('primary feature\n');
  const source = { kind: 'native-bot-checkout', projectDirectory: project.path, projectId: 'beta',
    botId: 'bot', sessionId: work.sessionId };
  expect(f.transfers).toEqual([{ source, sourceDirectory: checkout.directory, projectDirectory: project.path }]);

  f.reopen();
  const child = await f.call(work.sessionId, 'session.create', { prompt: 'Review one detail.', ownWork: true });
  await f.complete(child.sessionId, 'Detail reviewed.', work.sessionId);
  expect(child.directory).toBe(work.directory);
  expect(f.transfers).toHaveLength(1);
  expect(await fs.readdir(nativeRoot(f))).toHaveLength(2);
  const placement = createBotWorkSpacePlacement({ dataDir: f.root, getSpacesHost: () => null });
  expect(await placement.reuse({ rootSessionId: work.sessionId, botId: 'bot', projectId: 'beta', hostDirectory: project.path }))
    .toMatchObject({ state: 'unavailable', binding: { state: 'ready', source, sourceDirectory: checkout.directory } });
});

it('copies a clean project for read access and keeps that capture after correction access is granted', async () => {
  const f = await fixture();
  const project = f.projects.find(({ id }) => id === 'alpha');
  const work = await open(f, 'alpha');
  expect(f.transfers).toEqual([{ source: { kind: 'project', directory: project.path },
    sourceDirectory: project.path, projectDirectory: project.path }]);
  await expect(fs.stat(nativeRoot(f))).rejects.toMatchObject({ code: 'ENOENT' });

  await f.editBot({ projects: { alpha: 'pr' } });
  f.reopen();
  const child = await f.call(work.sessionId, 'session.create', { prompt: 'Read one detail.', ownWork: true });
  await f.complete(child.sessionId, 'Detail reviewed.', work.sessionId);
  expect(child.directory).toBe(work.directory);
  expect(f.transfers).toHaveLength(1);
  await expect(fs.stat(nativeRoot(f))).rejects.toMatchObject({ code: 'ENOENT' });
});

it.each(['revoked', 'unregistered', 'provider'])('allocates no checkout when %s admission is lost before placement', async (change) => {
  const f = await fixture();
  const main = (await f.chats.ensureMain('bot')).session;
  const admission = await f.chats.work.admit({ action: 'session.create', input: { projectId: 'beta', prompt: 'Review.' },
    callerSessionId: main.sessionId, contextSessionId: main.sessionId });
  const project = f.projects.find(({ id }) => id === 'beta');
  if (change === 'revoked') await f.editBot({ projects: {} });
  if (change === 'unregistered') f.projects.splice(f.projects.indexOf(project), 1);
  if (change === 'provider') await f.editBot({ space: { grants: [] } });

  await expect(admission.creation.place({ directory: project.path,
    selection: { model: { providerID: 'test', modelID: 'model' } } })).rejects.toBeInstanceOf(Error);
  expect(f.transfers).toEqual([]);
  await expect(fs.stat(nativeRoot(f))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('rechecks revoked project access on placed work without disturbing another authorized root', async () => {
  const f = await fixture();
  const beta = await open(f);
  const alpha = await open(f, 'alpha');
  const betaBinding = await f.chats.work.read(beta.sessionId);
  const alphaBinding = await f.chats.work.read(alpha.sessionId);
  const betaMessages = structuredClone(f.messages.get(beta.sessionId));
  const alphaMessages = structuredClone(f.messages.get(alpha.sessionId));
  await f.editBot({ projects: { alpha: 'read' } });
  const spaceRequests = [...f.spaceRequests];
  const hostRequests = [...f.hostRequests];

  await expect(f.chats.work.admitNative({ sessionId: beta.sessionId, directory: beta.directory }))
    .rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  expect(f.spaceRequests).toEqual(spaceRequests);
  expect(f.hostRequests).toEqual(hostRequests);
  expect(await f.chats.work.read(beta.sessionId)).toEqual(betaBinding);
  expect(f.messages.get(beta.sessionId)).toEqual(betaMessages);
  await expect(f.chats.work.admitNative({ sessionId: alpha.sessionId, directory: alpha.directory }))
    .resolves.toBe(true);
  const alphaRequests = f.spaceRequests.slice(spaceRequests.length);
  expect(alphaRequests.filter(({ id, method, path }) => id === alphaBinding.space.spaceId
    && method === 'GET' && path.includes(alpha.sessionId))).toHaveLength(1);
  expect(alphaRequests.filter(({ id, method, path }) => id === alphaBinding.space.spaceId
    && method === 'PATCH' && path.includes(alpha.sessionId))).toHaveLength(1);
  expect(f.hostRequests).toEqual(hostRequests);
  expect(await f.chats.work.read(alpha.sessionId)).toEqual(alphaBinding);
  expect(f.messages.get(alpha.sessionId)).toEqual(alphaMessages);
  expect(f.transfers).toHaveLength(2);
});

it('withholds a restarted native Space when its private checkout owner no longer matches', async () => {
  const f = await fixture();
  const work = await open(f);
  const files = await fs.readdir(nativeRoot(f));
  const file = path.join(nativeRoot(f), files.find((name) => name.endsWith('.json')));
  const record = JSON.parse(await fs.readFile(file, 'utf8'));
  await fs.writeFile(file, JSON.stringify({ ...record, owner: { ...record.owner, botId: 'another' } }));
  f.reopen();
  const before = f.spaceRequests.length;

  await expect(f.chats.work.admit({ action: 'session.create', input: { prompt: 'Read a detail.', ownWork: true },
    callerSessionId: work.sessionId, contextSessionId: work.sessionId }))
    .rejects.toMatchObject({ code: 'BOT_WORKTREE_OWNERSHIP' });
  expect(f.spaceRequests).toHaveLength(before);
  expect(f.transfers).toHaveLength(1);
});
