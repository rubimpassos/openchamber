import { afterEach, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { botGit } from './production-git.js';
import { commitFiles } from './production.test-support.js';
import { loadCheckoutModules } from './production-worktree-module.test-support.js';
import { adoptionFixture, interruptAdoption, primaryState } from './production-worktree-module-adoption.test-support.js';

let fixture;
afterEach(async () => { await fixture?.close(); fixture = null; });
const setup = async (native = true) => (fixture = await adoptionFixture(native));

test('shared materialization preserves legacy associated adoption and legacy ready descriptor reopening', async () => {
  const f = await setup(false);
  const before = await f.readRecord();

  expect(await f.adopt()).toEqual({ headSha: f.resultSha });

  expect(await f.readRecord()).toEqual(before);
  expect(await fs.readFile(path.join(f.checkout.directory, 'result.txt'), 'utf8')).toBe('promoted result\n');
  expect((await botGit(f.checkout.directory, ['write-tree'])).trim())
    .toBe((await botGit(f.resultDirectory, ['rev-parse', 'HEAD^{tree}'])).trim());
  expect(await f.makeWorktrees().create(f.legacyRequest)).toEqual(f.checkout);
  expect(await f.makeWorktrees().adoptIsolated({ ...f.legacyRequest, resultSha: f.resultSha })).toEqual({ headSha: f.resultSha });
});

test('native adoption and reopening preserve the dirty primary checkout and the legacy owner', async () => {
  const f = await setup();
  const legacy = await f.makeWorktrees().create(f.legacyRequest);
  const legacyFile = `${legacy.directory}.json`;
  const legacyRecord = await fs.readFile(legacyFile, 'utf8');
  await fs.writeFile(path.join(f.directory, 'old.js'), 'staged user work\n');
  await botGit(f.directory, ['add', 'old.js']);
  await fs.writeFile(path.join(f.directory, 'old.js'), 'unstaged user work\n');
  await fs.writeFile(path.join(f.directory, 'user-work'), 'untracked user work\n');
  const before = await primaryState(f);
  f.state.requests.length = 0;

  expect(await f.adopt()).toEqual({ headSha: f.resultSha });

  const reopened = f.reopen();
  expect(await reopened.resolve(f.request)).toEqual(f.checkout);
  expect(await reopened.adoptIsolated(f.adoption, f.admission)).toEqual({ headSha: f.resultSha });
  expect(await fs.readFile(path.join(f.checkout.directory, 'old.js'), 'utf8')).toBe('export const value = 2;\n');
  expect((await botGit(f.checkout.directory, ['rev-parse', 'HEAD'])).trim()).toBe(f.resultSha);
  expect((await botGit(f.checkout.directory, ['symbolic-ref', 'HEAD'])).trim()).toBe(`refs/heads/${f.checkout.branch}`);
  expect((await botGit(f.checkout.directory, ['write-tree'])).trim())
    .toBe((await botGit(f.resultDirectory, ['rev-parse', 'HEAD^{tree}'])).trim());
  expect((await botGit(f.checkout.directory, ['status', '--porcelain=v1', '--ignored=matching'])).trim()).toBe('');
  expect(await primaryState(f)).toEqual(before);
  expect(await fs.readFile(legacyFile, 'utf8')).toBe(legacyRecord);
  expect(f.access.checks).toEqual([f.adoption, f.adoption]);
  expect(f.state.requests).toEqual([]);
});

test('native adoption requires current application admission inside the owner lock', async () => {
  const f = await setup();
  const before = await fs.readFile(f.file, 'utf8');
  const checking = Promise.withResolvers();
  const registered = Promise.withResolvers();
  const admission = { ...f.admission, readSettings: async () => {
    checking.resolve();
    await registered.promise;
    return { projects: [f.project] };
  } };
  const pending = f.owner.adoptIsolated(f.adoption, admission);
  await checking.promise;
  f.access.allowed = false;
  registered.resolve();

  await expect(pending).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });

  expect(f.access.checks).toEqual([f.adoption]);
  expect(await fs.readFile(f.file, 'utf8')).toBe(before);
  expect((await botGit(f.checkout.directory, ['rev-parse', 'HEAD'])).trim()).toBe(f.base);
  expect(await fs.readFile(path.join(f.checkout.directory, 'old.js'), 'utf8')).toBe('export const value = 1;\n');
});

test('native adoption refuses a missing admission dependency without persisting an intent', async () => {
  const f = await setup();
  const before = await fs.readFile(f.file, 'utf8');

  await expect(f.owner.adoptIsolated(f.adoption)).rejects.toThrow(TypeError);

  expect(await fs.readFile(f.file, 'utf8')).toBe(before);
  expect((await botGit(f.checkout.directory, ['rev-parse', 'HEAD'])).trim()).toBe(f.base);
});

for (const mismatch of ['registration', 'project-id', 'owner', 'source', 'sidecar', 'start-ref', 'result-ref']) {
  test(`native adoption retains the checkout on an ordinary ${mismatch} absence or mismatch`, async () => {
    const f = await setup();
    const before = await fs.readFile(f.file, 'utf8');
    let admission = f.admission;
    let adoption = f.adoption;
    let code = 'BOT_WORKTREE_OWNERSHIP';
    switch (mismatch) {
      case 'registration':
        admission = { ...admission, readSettings: async () => ({ projects: [] }) };
        code = 'agent_project_unregistered';
        break;
      case 'project-id':
        admission = { ...admission, readSettings: async () => ({ projects: [{ ...f.project, id: 'other-project' }] }) };
        break;
      case 'owner': adoption = { ...adoption, owner: { ...adoption.owner, botId: 'other-bot' } }; break;
      case 'source': {
        const source = { ...f.source, sessionId: 'ses_other' };
        adoption = { ...adoption, association: { ...f.association, source } };
        await fs.writeFile(f.sidecar, JSON.stringify({ ...f.metadata, source }));
        code = 'BOT_ISOLATED_SOURCE_MISMATCH';
        break;
      }
      case 'sidecar':
        await fs.rename(f.sidecar, `${f.sidecar}.retained`);
        code = 'BOT_ISOLATED_RESULT_NOT_PROMOTED';
        break;
      case 'start-ref':
      case 'result-ref':
        await botGit(f.checkout.directory, ['update-ref', mismatch === 'start-ref' ? f.metadata.ref : f.resultRef,
          mismatch === 'start-ref' ? f.resultSha : f.base]);
        code = 'BOT_ISOLATED_RESULT_NOT_PROMOTED';
        break;
    }

    await expect(f.owner.adoptIsolated(adoption, admission)).rejects.toMatchObject({ code });

    expect(await fs.readFile(f.file, 'utf8')).toBe(before);
    expect((await botGit(f.checkout.directory, ['rev-parse', 'HEAD'])).trim()).toBe(f.base);
    expect(f.access.checks).toEqual([]);
  });
}

test('native adoption never uses a sibling Space promoted-ref fallback', async () => {
  const f = await setup();
  const association = { ...f.association, spaceId: 'f'.repeat(12) };

  await expect(f.owner.adoptIsolated({ ...f.adoption, association }, f.admission))
    .rejects.toMatchObject({ code: 'BOT_ISOLATED_RESULT_NOT_PROMOTED' });

  expect((await f.readRecord()).state).toBe('ready');
  expect((await botGit(f.checkout.directory, ['rev-parse', 'HEAD'])).trim()).toBe(f.base);
});

test('native adoption preserves an ordinary dirty checkout and a divergent committed head', async () => {
  const f = await setup();
  await fs.writeFile(path.join(f.checkout.directory, 'local-note'), 'keep local data\n');
  await expect(f.adopt()).rejects.toMatchObject({ code: 'BOT_WORKTREE_DIRTY' });
  const own = await commitFiles(f.checkout.directory, { 'local-note': 'keep local data\n' }, 'New local work');

  await expect(f.adopt()).rejects.toMatchObject({ code: 'BOT_ISOLATED_ANCESTRY' });

  expect((await f.readRecord()).state).toBe('ready');
  expect((await botGit(f.checkout.directory, ['rev-parse', 'HEAD'])).trim()).toBe(own);
  expect(await fs.readFile(path.join(f.checkout.directory, 'local-note'), 'utf8')).toBe('keep local data\n');
});

for (const interruptedState of ['adopting', 'materialized', 'ready']) {
  test(`native restart recovers an interrupted ${interruptedState} write with its exact persisted Space intent`, async () => {
    const f = await setup();
    await expect(interruptAdoption(f, f.owner, interruptedState)).rejects.toMatchObject({ code: 'EIO' });
    const intent = await f.readRecord();
    expect(intent).toMatchObject({ state: 'adopting', adoption: { fromSha: f.base, resultSha: f.resultSha,
      resultRef: f.resultRef, association: f.association } });
    const reopened = f.reopen();
    await expect(reopened.resolve(f.request)).rejects.toMatchObject({ code: 'BOT_WORKTREE_CREATE_UNSETTLED' });
    await expect(reopened.create(f.request)).rejects.toMatchObject({ code: 'BOT_WORKTREE_CREATE_UNSETTLED' });
    f.access.allowed = false;
    await expect(reopened.adoptIsolated(f.adoption, f.admission)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
    expect(await f.readRecord()).toEqual(intent);
    f.access.allowed = true;

    expect(await reopened.adoptIsolated(f.adoption, f.admission)).toEqual({ headSha: f.resultSha });

    expect(await reopened.resolve(f.request)).toEqual(f.checkout);
    expect((await botGit(f.checkout.directory, ['rev-parse', 'HEAD'])).trim()).toBe(f.resultSha);
    expect(await fs.readFile(path.join(f.checkout.directory, 'result.txt'), 'utf8')).toBe('promoted result\n');
  });
}

test('a failed native intent write leaves the ready owner and old checkout unchanged', async () => {
  const f = await setup();
  const before = await fs.readFile(f.file, 'utf8');
  const rename = fs.rename.bind(fs);
  const interrupted = spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to === f.file) throw Object.assign(new Error('Intent not persisted'), { code: 'EIO' });
    return rename(from, to);
  });

  try { await expect(f.adopt()).rejects.toMatchObject({ code: 'EIO' }); }
  finally { interrupted.mockRestore(); }

  expect(await fs.readFile(f.file, 'utf8')).toBe(before);
  expect((await botGit(f.checkout.directory, ['rev-parse', 'HEAD'])).trim()).toBe(f.base);
  expect(await f.reopen().resolve(f.request)).toEqual(f.checkout);
});

test('native recovery retains the exact intent and new local data when the interrupted tree changes', async () => {
  const f = await setup();
  await expect(interruptAdoption(f, f.owner, 'adopting')).rejects.toMatchObject({ code: 'EIO' });
  const before = await f.readRecord();
  await fs.writeFile(path.join(f.checkout.directory, 'old.js'), 'retained local work\n');

  await expect(f.reopen().adoptIsolated(f.adoption, f.admission)).rejects.toMatchObject({ code: 'BOT_ISOLATED_ADOPTION_UNSETTLED' });

  expect(await f.readRecord()).toEqual(before);
  expect(await fs.readFile(path.join(f.checkout.directory, 'old.js'), 'utf8')).toBe('retained local work\n');
  expect((await botGit(f.checkout.directory, ['rev-parse', 'HEAD'])).trim()).toBe(f.base);
});

for (const protection of ['current admission', 'private source', 'durable intent']) {
  test(`the native ${protection} assertion turns red when its owner is removed in a disposable module copy`, async () => {
    const f = await setup();
    const target = protection === 'current admission' ? 'await admission.assertCurrent(request);'
      : protection === 'private source' ? "if (!sameTransferSource(owner.source, association.source)) fail('BOT_ISOLATED_SOURCE_MISMATCH');"
        : 'await owner.save(request, record);';
    const modules = await loadCheckoutModules(path.join(f.root, 'mutant'), { 'production-worktree-adoption': (source) => {
      expect(source).toContain(target);
      return source.replaceAll(target, '');
    } });
    const mutant = modules.owner.createNativeCheckoutOwner(f.dataDir);
    if (protection === 'durable intent') {
      const probe = async () => {
        await expect(interruptAdoption(f, mutant)).rejects.toMatchObject({ code: 'EIO' });
        expect((await f.readRecord()).state).toBe('adopting');
      };
      await expect(probe()).rejects.toThrow(/expected 'ready' to be 'adopting'/);
    } else {
      let adoption = f.adoption;
      if (protection === 'current admission') f.access.allowed = false;
      else {
        const source = { ...f.source, sessionId: 'ses_other' };
        await fs.writeFile(f.sidecar, JSON.stringify({ ...f.metadata, source }));
        adoption = { ...adoption, association: { ...f.association, source } };
      }
      const probe = async () => expect(mutant.adoptIsolated(adoption, f.admission)).rejects.toMatchObject({
        code: protection === 'current admission' ? 'BOT_PROJECT_ACCESS_REQUIRED' : 'BOT_ISOLATED_SOURCE_MISMATCH',
      });
      await expect(probe()).rejects.toThrow(/promise resolved/);
    }
  });
}
