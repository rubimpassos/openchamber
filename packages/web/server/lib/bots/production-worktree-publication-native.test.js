import { afterEach, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { botGit } from './production-git.js';
import { nativePublicationFixture } from './production-worktree-publication-native.test-support.js';
import { loadCheckoutModules } from './production-worktree-module.test-support.js';

let fixture;
afterEach(async () => { await fixture?.close(); fixture = null; });
const setup = async () => (fixture = await nativePublicationFixture());

test('native reservations share version 1 with unchanged legacy entries and separate item/session identities', async () => {
  const f = await setup();
  await f.legacy.bindPublication({ ...f.request, branch: 'fix/legacy' });
  const savedLegacy = await fs.readFile(f.legacyFile, 'utf8');
  const legacyRegistry = await f.registry();
  const legacyView = await f.legacy.readPublication({ repositoryId: f.legacyRecord.repositoryId, botId: f.bot.id, itemId: f.item.id });
  const index = await fs.readFile(path.join(f.directory, '.git', 'index'));
  expect(await f.read()).toBeNull();

  expect(await f.bind()).toEqual({ publicationBranch: 'fix/native' });

  const publication = { ...f.identity, publicationBranch: 'fix/native' };
  expect(await f.read()).toEqual({ ...publication, localBranch: f.checkout.branch, directory: f.checkout.directory });
  expect(await f.reopen().readPublication(f.nativeRequest, f.admission)).toEqual(await f.read());
  expect(await f.record()).toEqual({ ...f.checkout, publication });
  expect((await f.record()).identityId).toBe('local');
  const registry = await f.registry();
  expect(registry.version).toBe(1);
  expect(registry.repositoryId).toBe(f.checkout.repositoryId);
  expect(registry.reservations).toHaveLength(2);
  expect(registry.reservations[0]).toEqual(legacyRegistry.reservations[0]);
  expect(registry.reservations[1].owner).toMatchObject({ owner: f.nativeRequest.owner,
    directory: f.checkout.directory, branch: f.checkout.branch, identityId: 'local', publication });
  expect(await fs.readFile(f.legacyFile, 'utf8')).toBe(savedLegacy);
  expect(await f.legacy.readPublication({ repositoryId: f.legacyRecord.repositoryId, botId: f.bot.id, itemId: f.item.id })).toEqual(legacyView);
  expect(await fs.readFile(path.join(f.directory, '.git', 'index'))).toEqual(index);
  expect((await botGit(f.checkout.directory, ['rev-parse', 'HEAD'])).trim()).toBe(f.base);
  expect(f.state.requests.every((request) => request.method === 'GET')).toBe(true);
});

for (const first of ['legacy', 'native', 'concurrent']) {
  test(`one repository reservation excludes both owner kinds when ${first} binds first`, async () => {
    const f = await setup();
    const legacy = () => f.legacy.bindPublication({ ...f.request, branch: 'fix/shared' });
    const native = () => f.bind('fix/shared');

    if (first === 'concurrent') {
      const results = await Promise.allSettled([legacy(), native()]);
      expect(results.filter((result) => result.status === 'fulfilled').map((result) => result.value))
        .toEqual([{ publicationBranch: 'fix/shared' }]);
      expect(results.filter((result) => result.status === 'rejected').map((result) => result.reason.code))
        .toEqual(['BOT_PUBLICATION_RESERVED']);
    } else {
      await (first === 'legacy' ? legacy() : native());
      await expect(first === 'legacy' ? native() : legacy()).rejects.toMatchObject({ code: 'BOT_PUBLICATION_RESERVED' });
    }

    expect((await f.registry()).reservations).toHaveLength(1);
    expect((await fs.readdir(path.dirname(f.registryFile))).filter((name) => name.endsWith('.publications.json')))
      .toEqual([path.basename(f.registryFile)]);
  });
}

test('native replay keeps its captured identity and permits later history only with the existing reservation', async () => {
  const f = await setup();
  await f.bind();
  const saved = await fs.readFile(f.registryFile, 'utf8');
  f.publicationState.started = true;
  f.publicationState.remotes.set('fix/native', f.base);
  f.publicationState.failedRead = true;

  expect(await f.reopen().bindPublication({ ...f.nativeRequest, branch: 'fix/native' }, f.admission))
    .toEqual({ publicationBranch: 'fix/native' });

  expect(f.publicationState.reads).toEqual(['default', 'fix/native']);
  expect(f.publicationState.checks.at(-1).publication).toEqual({ ...f.identity, publicationBranch: 'fix/native' });
  expect(await fs.readFile(f.registryFile, 'utf8')).toBe(saved);
  await expect(f.bind('fix/replacement')).rejects.toMatchObject({ code: 'BOT_PUBLICATION_IMMUTABLE' });
});

for (const refusal of ['recorded-base', 'current-default', 'existing-remote', 'provider-failure', 'remote-failure', 'access', 'history', 'registration']) {
  test(`a native ${refusal} refusal leaves no publication or reservation`, async () => {
    const f = await setup();
    let branch = 'fix/native';
    let code = 'BOT_PUBLICATION_BASE';
    let admission = f.admission;
    switch (refusal) {
      case 'recorded-base': branch = 'main'; break;
      case 'current-default': f.publicationState.defaultBranch = branch; break;
      case 'existing-remote': f.publicationState.remotes.set(branch, f.base); code = 'BOT_PUBLICATION_REMOTE_EXISTS'; break;
      case 'provider-failure': f.publicationState.failedRead = true; code = 'BOT_SERVICE_REJECTED'; break;
      case 'remote-failure': f.publicationState.failedRemoteRead = true; code = 'BOT_SERVICE_REJECTED'; break;
      case 'access': f.publicationState.allowed = false; code = 'BOT_PROJECT_ACCESS_REQUIRED'; break;
      case 'history': f.publicationState.started = true; code = 'BOT_PUBLICATION_ALREADY_STARTED'; break;
      case 'registration': admission = { ...admission, readSettings: async () => ({ projects: [] }) }; code = 'agent_project_unregistered'; break;
    }
    const saved = await fs.readFile(f.file, 'utf8');

    await expect(f.native.bindPublication({ ...f.nativeRequest, branch }, admission)).rejects.toMatchObject({ code });

    expect(await fs.readFile(f.file, 'utf8')).toBe(saved);
    await expect(fs.stat(f.registryFile)).rejects.toMatchObject({ code: 'ENOENT' });
  });
}

for (const mismatch of ['owner', 'identity', 'identity-revision', 'repository', 'destination']) {
  test(`native publication bind and read refuse a changed ${mismatch}`, async () => {
    const f = await setup();
    await f.bind();
    let request = f.nativeRequest;
    let code = 'BOT_IDENTITY_CHANGED';
    switch (mismatch) {
      case 'owner': request = { ...request, owner: { ...request.owner, botId: 'other-bot' } }; code = 'BOT_WORKTREE_OWNERSHIP'; break;
      case 'identity': f.publicationState.identity = { ...f.identity, identityId: 'other-identity' }; break;
      case 'identity-revision': f.publicationState.identity = { ...f.identity, identityRevision: 2 }; break;
      case 'repository': f.publicationState.identity = { ...f.identity, target: { ...f.identity.target, repositoryId: 'other-repository' } }; code = 'BOT_WORKTREE_OWNERSHIP'; break;
      case 'destination': f.publicationState.identity = { ...f.identity, target: { ...f.identity.target, repo: 'other' } }; code = 'BOT_DESTINATION_CHANGED'; break;
    }
    const saved = await fs.readFile(f.registryFile, 'utf8');

    await expect(f.native.bindPublication({ ...request, branch: 'fix/native' }, f.admission)).rejects.toMatchObject({ code });
    await expect(f.native.readPublication(request, f.admission)).rejects.toMatchObject({ code });

    expect(await fs.readFile(f.registryFile, 'utf8')).toBe(saved);
  });
}

for (const interruption of ['registry-before', 'registry-after', 'owner']) {
  test(`native reservation replay recovers a local ${interruption} persistence interruption`, async () => {
    const f = await setup();
    const rename = fs.rename.bind(fs);
    const failure = spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (to === (interruption === 'owner' ? f.file : f.registryFile)) {
        if (interruption === 'registry-after') await rename(from, to);
        throw Object.assign(new Error('Controlled persistence interruption'), { code: 'EIO' });
      }
      return rename(from, to);
    });
    try { await expect(f.bind()).rejects.toMatchObject({ code: 'EIO' }); }
    finally { failure.mockRestore(); }
    expect((await f.record()).publication).toBeUndefined();
    if (interruption === 'registry-before') {
      expect(await f.read()).toBeNull();
    } else {
      expect((await f.registry()).reservations).toHaveLength(1);
      await expect(f.read()).rejects.toMatchObject({ code: 'BOT_PUBLICATION_OWNERSHIP' });
      await expect(f.legacy.bindPublication({ ...f.request, branch: 'fix/native' })).rejects.toMatchObject({ code: 'BOT_PUBLICATION_RESERVED' });
      await expect(f.bind('fix/other')).rejects.toMatchObject({ code: 'BOT_PUBLICATION_IMMUTABLE' });
      f.publicationState.remotes.set('fix/native', f.base);
      f.publicationState.started = true;
      f.publicationState.identity = { ...f.identity, identityRevision: 2 };
      await expect(f.bind()).rejects.toMatchObject({ code: 'BOT_IDENTITY_CHANGED' });
      f.publicationState.identity = f.identity;
    }

    expect(await f.reopen().bindPublication({ ...f.nativeRequest, branch: 'fix/native' }, f.admission))
      .toEqual({ publicationBranch: 'fix/native' });

    expect((await f.read()).publicationBranch).toBe('fix/native');
    expect((await f.registry()).reservations).toHaveLength(1);
    expect(f.publicationState.reads).toEqual(interruption === 'registry-before'
      ? ['default', 'fix/native', 'default', 'fix/native'] : ['default', 'fix/native']);
  });
}

test('native reads refuse lost registry linkage and mismatched captured checkout ownership', async () => {
  const f = await setup();
  await f.bind();
  const registry = await fs.readFile(f.registryFile, 'utf8');
  await fs.rename(f.registryFile, `${f.registryFile}.retained`);
  await expect(f.read()).rejects.toMatchObject({ code: 'BOT_PUBLICATION_OWNERSHIP' });
  await fs.writeFile(f.registryFile, registry);
  const record = await f.record();
  await fs.writeFile(f.file, JSON.stringify({ ...record, directoryIdentity: '0:0' }));

  await expect(f.read()).rejects.toMatchObject({ code: 'BOT_WORKTREE_OWNERSHIP' });

  expect(await fs.readFile(f.registryFile, 'utf8')).toBe(registry);
});

for (const protection of ['branch exclusion', 'identity revision']) {
  test(`the ${protection} refusal discriminates its production owner in a disposable module copy`, async () => {
    const f = await setup();
    const target = protection === 'branch exclusion'
      ? "if (registry.reservations.some((entry) => entry.publicationBranch === candidate.branch)) fail('BOT_PUBLICATION_RESERVED');"
      : "if (identity.identityId !== previous.identityId || identity.identityRevision !== previous.identityRevision) fail('BOT_IDENTITY_CHANGED');";
    const modules = await loadCheckoutModules(path.join(f.root, 'mutant'), { 'production-worktree-publication': (source) => {
      expect(source).toContain(target);
      return source.replace(target, '');
    } });
    let code;
    if (protection === 'branch exclusion') {
      await f.legacy.bindPublication({ ...f.request, branch: 'fix/native' });
      code = 'BOT_PUBLICATION_RESERVED';
    } else {
      await f.bind();
      f.publicationState.identity = { ...f.identity, identityRevision: 2 };
      code = 'BOT_IDENTITY_CHANGED';
    }
    const probe = (native) => expect(native.bindPublication({ ...f.nativeRequest, branch: 'fix/native' }, f.admission))
      .rejects.toMatchObject({ code });
    await probe(f.native);

    const red = probe(modules.owner.createNativeCheckoutOwner(f.dataDir));
    if (protection === 'branch exclusion') {
      await expect(red).rejects.toMatchObject({ name: 'AssertionError', message: expect.stringContaining('BOT_PUBLICATION_RESERVED') });
    } else await expect(red).rejects.toThrow(/promise resolved/);

    await probe(f.native);
  });
}
