import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { botGit } from './production-git.js';
import { reservationFixture, reservationMutation } from './native-work-publication-reservation.test-support.js';

let fixture;
afterEach(async () => { await fixture?.close(); fixture = null; });
const setup = async () => (fixture = await reservationFixture());

test.each(['pr', 'merge'])('reserves through selected identity at its actual revision with %s access', async (access) => {
  const f = await setup();
  f.current.bot.projects[f.project.id] = access;
  const [original] = await f.identities.list();
  const selected = await f.identities.update(original.id, original.revision, {
    kind: 'github-account', accountId: 'selected-account', credentialRevision: 1, label: 'Revised selection',
  });
  await fs.writeFile(path.join(f.directory, 'old.js'), 'staged\n');
  await botGit(f.directory, ['add', 'old.js']);
  await fs.writeFile(path.join(f.directory, 'old.js'), 'unstaged\n');
  await fs.writeFile(path.join(f.directory, 'untracked'), 'retained\n');
  const primary = await f.primary();
  expect(await f.adapter.readPublication(f.sessionId)).toBeNull();

  expect(await f.adapter.bindPublication(f.sessionId, 'fix/native')).toEqual({ publicationBranch: 'fix/native' });

  expect(await f.build().readPublication(f.sessionId)).toEqual({
    identityId: selected.id, identityRevision: 2,
    target: { repositoryId: f.checkout.repositoryId, owner: 'acme', repo: 'app' }, publicationBranch: 'fix/native',
  });
  expect(await f.primary()).toEqual(primary);
  expect(await fs.readFile(path.join(f.directory, 'untracked'), 'utf8')).toBe('retained\n');
  expect(f.state.requests.every((entry) => entry.method === 'GET'
    && entry.authorization === 'Bearer fixture-selected-token')).toBe(true);
  expect(f.state.requests.map((entry) => entry.path).filter((url) => url !== '/user'))
    .toEqual(['/repos/acme/app', '/repos/acme/app/git/ref/heads/fix%2Fnative']);
});

test.each([
  [401, 'BOT_SERVICE_AUTH_REQUIRED'], [403, 'BOT_SERVICE_AUTH_REQUIRED'],
  [429, 'BOT_SERVICE_REJECTED'], [500, 'BOT_SERVICE_REJECTED'],
  [200, 'BOT_SERVICE_RESPONSE_INVALID'],
])('branch response %s cannot be treated as absence', async (status, code) => {
  const f = await setup();
  f.state.status = status;

  await expect(f.adapter.bindPublication(f.sessionId, 'fix/native')).rejects.toMatchObject({ code });

  expect(await f.adapter.readPublication(f.sessionId)).toBeNull();
});

test.each(['read', 'absent', 'disabled', 'auxiliary', 'owner', 'project', 'remote-mode', 'history'])(
  'refuses current %s admission without reserving', async (failure) => {
    const f = await setup();
    let code = 'BOT_PROJECT_ACCESS_REQUIRED';
    switch (failure) {
      case 'read': f.current.bot.projects[f.project.id] = 'read'; break;
      case 'absent': delete f.current.bot.projects[f.project.id]; break;
      case 'disabled': f.current.bot.enabled = false; break;
      case 'auxiliary': f.current.work.role = 'auxiliary'; code = 'BOT_WORK_SCOPE_MISMATCH'; break;
      case 'owner': f.current.work.botId = 'another-bot'; code = 'BOT_WORK_SCOPE_MISMATCH'; break;
      case 'project': f.admission.readSettings = async () => ({ projects: [] }); code = 'agent_project_unregistered'; break;
      case 'remote-mode': f.current.local = false; code = 'BOT_NATIVE_PUBLICATION_UNAVAILABLE'; break;
      case 'history': f.state.started = true; code = 'BOT_PUBLICATION_ALREADY_STARTED'; break;
    }

    await expect(f.adapter.bindPublication(f.sessionId, 'fix/native')).rejects.toMatchObject({ code });

    expect((await f.checkouts.resolve(f.request)).publication).toBeUndefined();
  });

test.each(['grant', 'work'])('rechecks current %s after acquiring checkout ownership', async (change) => {
  const f = await setup();
  let reads = 0;
  f.admission.withCurrent = async (_sessionId, operation) => {
    if (++reads === 2) {
      if (change === 'grant') f.current.bot.projects[f.project.id] = 'read';
      else f.current.work.directory = f.root;
    }
    return operation(f.current);
  };

  await expect(f.adapter.bindPublication(f.sessionId, 'fix/native')).rejects.toMatchObject({
    code: change === 'grant' ? 'BOT_PROJECT_ACCESS_REQUIRED' : 'BOT_WORK_SCOPE_MISMATCH',
  });

  expect(f.state.requests).toEqual([]);
});

test('an omitted private history port has no permissive fallback', async () => {
  const f = await setup();
  delete f.admission.assertHistory;

  await expect(f.adapter.bindPublication(f.sessionId, 'fix/native')).rejects.toBeInstanceOf(TypeError);

  expect((await f.checkouts.resolve(f.request)).publication).toBeUndefined();
});

test.each(['revision', 'selection', 'destination'])('owner refuses changed %s on read and replay', async (change) => {
  const f = await setup();
  await f.adapter.bindPublication(f.sessionId, 'fix/native');
  let code = 'BOT_IDENTITY_CHANGED';
  switch (change) {
    case 'revision': {
      const [identity] = await f.identities.list();
      await f.identities.update(identity.id, identity.revision, {
        kind: 'github-account', accountId: 'selected-account', credentialRevision: 1, label: 'Changed revision',
      });
      break;
    }
    case 'selection': {
      const identity = await f.identities.create({
        kind: 'github-account', accountId: 'other-account', credentialRevision: 1, label: 'Alternative',
      });
      f.current.bot.identity.github = { kind: 'account', accountId: identity.accountId };
      break;
    }
    case 'destination':
      await botGit(f.directory, ['remote', 'set-url', 'origin', 'https://github.com/acme/other.git']);
      code = 'BOT_DESTINATION_CHANGED'; break;
  }

  await expect(f.adapter.readPublication(f.sessionId)).rejects.toMatchObject({ code });
  await expect(f.build().bindPublication(f.sessionId, 'fix/native')).rejects.toMatchObject({ code });
});

test.each(['grant', 'offline', 'wrong-ref', 'present', 'default'])('provider %s refuses reservation', async (failure) => {
  const f = await setup();
  let code;
  switch (failure) {
    case 'grant': f.state.userStatus = 403; code = 'BOT_SERVICE_AUTH_REQUIRED'; break;
    case 'offline': f.state.offline = true; code = 'BOT_SERVICE_UNAVAILABLE'; break;
    case 'wrong-ref':
      f.state.status = 200;
      f.state.response = { ref: 'refs/heads/other', object: { sha: f.base } };
      code = 'BOT_GIT_REMOTE_CHANGED'; break;
    case 'present':
      f.state.status = 200;
      f.state.response = { ref: 'refs/heads/fix/native', object: { sha: f.base } };
      code = 'BOT_PUBLICATION_REMOTE_EXISTS'; break;
    case 'default': f.state.defaultBranch = 'fix/native'; code = 'BOT_PUBLICATION_BASE'; break;
  }

  await expect(f.adapter.bindPublication(f.sessionId, 'fix/native')).rejects.toMatchObject({ code });

  expect((await f.checkouts.resolve(f.request)).publication).toBeUndefined();
});

test('replay still requires history admission but does not repeat remote absence reads', async () => {
  const f = await setup();
  await f.adapter.bindPublication(f.sessionId, 'fix/native');
  f.state.started = true;
  f.state.status = 503;
  const reads = f.state.requests.filter((entry) => entry.path !== '/user');

  expect(await f.build().bindPublication(f.sessionId, 'fix/native')).toEqual({ publicationBranch: 'fix/native' });

  expect(f.state.requests.filter((entry) => entry.path !== '/user')).toEqual(reads);
  f.state.historyAllowed = false;
  await expect(f.adapter.readPublication(f.sessionId)).rejects.toMatchObject({ code: 'BOT_PUBLICATION_ALREADY_STARTED' });
});

test.each([
  { name: 'history', from: 'await admission.assertHistory(current, scope, binding);', to: '',
    code: 'BOT_PUBLICATION_ALREADY_STARTED' },
  { name: 'access', from: "|| access !== 'pr' && access !== 'merge'", to: '',
    code: 'BOT_PROJECT_ACCESS_REQUIRED' },
  { name: 'selection', from: 'bot: current.bot }', to: 'bot: current.bot, binding: scope.publication }',
    code: 'BOT_IDENTITY_CHANGED' },
])('sensitivity: $name refusal fails when its adapter protection is removed', async (mutation) => {
  const f = await setup();
  await f.adapter.bindPublication(f.sessionId, 'fix/native');
  switch (mutation.name) {
    case 'history': f.state.historyAllowed = false; break;
    case 'access': f.current.bot.projects[f.project.id] = 'read'; break;
    case 'selection':
      await f.identities.create({ kind: 'github-account', accountId: 'other-account',
        credentialRevision: 1, label: 'Changed selection' });
      f.current.bot.identity.github = { kind: 'account', accountId: 'other-account' };
      break;
  }
  const probe = async (adapter) =>
    expect(adapter.readPublication(f.sessionId)).rejects.toMatchObject({ code: mutation.code });
  await probe(f.adapter);
  const { createNativeWorkPublicationReservation } = await reservationMutation(f.root, mutation);

  await expect(probe(f.build(createNativeWorkPublicationReservation))).rejects.toThrow('promise resolved');

  await probe(f.adapter);
});
