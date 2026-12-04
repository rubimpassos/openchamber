import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { removeTestHosts } from '../spaces/code-in-bait.js';
import { botGit } from './production-git.js';
import { cleanupNativeCorrections, mutationModule, nativeCorrectionFixture, SPACE_ID } from './native-work-correction.test-support.js';

afterEach(async () => { vi.restoreAllMocks(); await cleanupNativeCorrections(); removeTestHosts(); });

it.each(['pr', 'merge'])('exports, adopts and inspects the exact recorded %s work result while retaining primary files and index', async (access) => {
  const f = await nativeCorrectionFixture(access);
  const primary = f.primaryState();
  fs.writeFileSync(path.join(f.inside, 'value.test.js'), 'regression candidate, never executed\n');
  f.insideGit(['add', 'value.test.js']);
  f.insideGit(['commit', '-m', 'Regression candidate']);
  const testSha = f.insideGit(['rev-parse', 'HEAD']).trim();
  fs.writeFileSync(path.join(f.inside, 'value.js'), 'export const value = 2;\n');
  f.insideGit(['add', 'value.js']);
  f.insideGit(['commit', '-m', 'Correction candidate']);
  const resultSha = f.insideGit(['rev-parse', 'HEAD']).trim();

  const result = await f.build()(f.sessionId);

  expect(result).toMatchObject({ resultSha, association: { spaceId: SPACE_ID, source: f.state.placement.source },
    snapshot: { headSha: resultSha, baseSha: f.baseSha, baseBranch: 'main', remoteSha: null,
      testSha, fixSha: resultSha, testFiles: ['value.test.js'] } });
  expect(result.snapshot.diff).toContain('+export const value = 2;');
  expect(result.snapshot.diff).toContain('+regression candidate, never executed');
  expect(result.snapshot.diff).not.toContain('primary feature');
  expect(f.state.exported.result).toBe(resultSha);
  expect(await botGit(f.checkout.directory, ['rev-parse', 'HEAD'])).toBe(`${resultSha}\n`);
  expect(await botGit(f.checkout.directory, ['write-tree'])).toBe(`${f.insideGit(['rev-parse', 'HEAD^{tree}']).trim()}\n`);
  expect(fs.readFileSync(path.join(f.checkout.directory, 'value.js'), 'utf8')).toBe('export const value = 2;\n');
  expect(f.primaryState()).toEqual(primary);
  expect(f.state.exports).toBe(1);
});

it.each(['read', 'revoked', 'disabled', 'unregistered', 'project-id', 'project-path', 'auxiliary', 'old-source',
  'source-directory', 'source-owner', 'space', 'separated'])('refuses ordinary %s admission before exporting a candidate', async (change) => {
  const f = await nativeCorrectionFixture();
  const primary = f.primaryState();
  switch (change) {
    case 'read': f.state.bot.projects.project = 'read'; break;
    case 'revoked': f.state.bot.projects = {}; break;
    case 'disabled': f.state.bot.enabled = false; break;
    case 'unregistered': f.state.projects = []; break;
    case 'project-id': f.state.projects = [{ ...f.project, id: 'other' }]; break;
    case 'project-path': f.state.projects = [{ ...f.project, path: f.checkout.directory }]; break;
    case 'auxiliary': f.state.projectWork = (binding) => ({ ...binding, role: 'auxiliary' }); break;
    case 'old-source': f.state.placement = { ...f.state.placement, source: { kind: 'project', directory: f.directory } }; break;
    case 'source-directory': f.state.placement = { ...f.state.placement, sourceDirectory: f.directory }; break;
    case 'source-owner': f.state.placement = { ...f.state.placement,
      source: { ...f.state.placement.source, sessionId: 'ses_other' } }; break;
    case 'space': f.state.placement = { ...f.state.placement, capture: { ...f.state.placement.capture, spaceId: 'ff'.repeat(6) } }; break;
    case 'separated': f.state.local = false; break;
    default: throw new Error(`Unexpected fixture case ${change}`);
  }

  await expect(f.build()(f.sessionId)).rejects.toMatchObject({ code: change === 'read' || change === 'revoked' || change === 'disabled'
    ? 'BOT_PROJECT_ACCESS_REQUIRED' : change === 'unregistered' || change === 'project-path'
      ? 'agent_project_unregistered' : change === 'separated' ? 'BOT_NATIVE_CORRECTION_UNAVAILABLE' : 'BOT_WORK_SCOPE_MISMATCH' });

  expect(f.state.exports).toBe(0);
  expect(await botGit(f.checkout.directory, ['rev-parse', 'HEAD'])).toBe(`${f.baseSha}\n`);
  expect(f.primaryState()).toEqual(primary);
});

it('rechecks correction admission under the native lock after export and retains the exact candidate for later admission', async () => {
  const f = await nativeCorrectionFixture();
  fs.writeFileSync(path.join(f.inside, 'value.js'), 'export const value = 2;\n');
  f.state.afterExport = async (value) => { f.state.bot.projects.project = 'read'; return value; };

  await expect(f.build()(f.sessionId)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  const resultSha = f.state.exported.result;
  expect(await botGit(f.checkout.directory, ['rev-parse', 'HEAD'])).toBe(`${f.baseSha}\n`);
  fs.writeFileSync(path.join(f.inside, 'value.js'), 'a later Space candidate must stay inside\n');
  f.state.bot.projects.project = 'merge';
  const result = await f.build()(f.sessionId);

  expect(result.resultSha).toBe(resultSha);
  expect(fs.readFileSync(path.join(f.checkout.directory, 'value.js'), 'utf8')).toBe('export const value = 2;\n');
  expect(f.state.exports).toBe(1);
});

it('rechecks admission immediately before export after checkout resolution', async () => {
  const f = await nativeCorrectionFixture();
  let reads = 0;
  f.state.beforeCurrent = async () => { if (++reads === 2) f.state.bot.projects.project = 'read'; };

  await expect(f.build()(f.sessionId)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });

  expect(f.state.exports).toBe(0);
});

it.each(['intent', 'finalization'])('resumes an interrupted %s with its durable exact candidate without ordinary resolve or another export', async (phase) => {
  const f = await nativeCorrectionFixture();
  const primary = f.primaryState();
  fs.writeFileSync(path.join(f.inside, 'value.js'), 'export const value = 2;\n');
  const file = `${f.checkout.directory}.json`;
  const rename = fsPromises.rename.bind(fsPromises);
  const interruption = Object.assign(new Error('Ordinary persistence interruption'), { code: 'EIO' });
  const spy = vi.spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
    if (to === file) {
      const record = JSON.parse(fs.readFileSync(from, 'utf8'));
      if (phase === 'intent' && record.state === 'adopting') { await rename(from, to); throw interruption; }
      if (phase === 'finalization' && record.state === 'ready') throw interruption;
    }
    return rename(from, to);
  });
  await expect(f.build()(f.sessionId)).rejects.toBe(interruption);
  spy.mockRestore();
  const resultSha = f.state.exported.result;
  const intent = JSON.parse(fs.readFileSync(file, 'utf8'));
  expect(intent).toMatchObject({ state: 'adopting', adoption: { resultSha,
    association: { spaceId: SPACE_ID, source: f.state.placement.source } } });
  await expect(f.checkouts.resolve(f.request)).rejects.toMatchObject({ code: 'BOT_WORKTREE_CREATE_UNSETTLED' });
  await expect(f.placement.reuse(f.scope)).rejects.toMatchObject({ code: 'BOT_WORKTREE_CREATE_UNSETTLED' });
  fs.writeFileSync(path.join(f.inside, 'value.js'), 'different later Space work\n');
  f.state.bot.projects = {};
  await expect(f.build()(f.sessionId)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(intent);
  f.state.bot.projects.project = 'pr';

  const result = await f.build()(f.sessionId);

  expect(result.resultSha).toBe(resultSha);
  expect(result.snapshot.diff).toContain('+export const value = 2;');
  expect(f.state.exports).toBe(1);
  expect(f.primaryState()).toEqual(primary);
});

it.each(['lost-reply', 'wrong-association'])('keeps %s export unresolved across restart and refuses a second candidate', async (failure) => {
  const f = await nativeCorrectionFixture();
  fs.writeFileSync(path.join(f.inside, 'value.js'), 'export const value = 2;\n');
  f.state.afterExport = async (value) => {
    if (failure === 'lost-reply') throw new Error('Local export reply unavailable');
    return { ...value, association: { ...value.association, spaceId: 'ff'.repeat(6) } };
  };

  await expect(f.build()(f.sessionId)).rejects.toThrow();
  fs.writeFileSync(path.join(f.inside, 'value.js'), 'later Space work\n');
  await expect(f.build()(f.sessionId)).rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_EXPORT_UNSETTLED', state: 'needs-you' });

  expect(f.state.exports).toBe(1);
  expect(await botGit(f.checkout.directory, ['rev-parse', 'HEAD'])).toBe(`${f.baseSha}\n`);
});

it.each([
  { name: 'locked admission',
    from: 'const admission = { readSettings: options.admission.readSettings, assertCurrent: () => assertCurrent(capture) };',
    to: 'const admission = { readSettings: options.admission.readSettings, assertCurrent: async () => {} };' },
  { name: 'export intent', from: "await records.write(key, { version: 1, capture, state: 'exporting' });", to: 'void 0;' },
  { name: 'candidate replay',
    from: "let record = await records.read(key);\n      if (record && JSON.stringify(record.capture) !== JSON.stringify(capture)) refuse('BOT_WORK_SCOPE_MISMATCH');\n      if (!record) {",
    to: "let record = null;\n      if (record && JSON.stringify(record.capture) !== JSON.stringify(capture)) refuse('BOT_WORK_SCOPE_MISMATCH');\n      if (!record) {" },
])('the ordinary $name assertion turns red in a disposable operation copy', async (mutation) => {
  const f = await nativeCorrectionFixture();
  const { createNativeWorkCorrection: mutant } = await mutationModule(f.host.root, mutation);
  const probe = async (fixture, operation) => {
    const f = fixture;
    fs.writeFileSync(path.join(f.inside, 'value.js'), 'export const value = 2;\n');
    switch (mutation.name) {
      case 'locked admission':
        f.state.afterExport = async (value) => { f.state.bot.projects.project = 'read'; return value; };
        await expect(operation(f.sessionId)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
        expect(await botGit(f.checkout.directory, ['rev-parse', 'HEAD'])).toBe(`${f.baseSha}\n`);
        break;
      case 'export intent':
        f.state.afterExport = async () => { throw new Error('Export reply unavailable'); };
        await expect(operation(f.sessionId)).rejects.toThrow('Export reply unavailable');
        await expect(operation(f.sessionId)).rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_EXPORT_UNSETTLED' });
        break;
      case 'candidate replay': {
        f.insideGit(['add', 'value.js']);
        f.insideGit(['commit', '-m', 'Recorded first candidate']);
        const first = await operation(f.sessionId);
        fs.writeFileSync(path.join(f.inside, 'later.txt'), 'ordinary later Space work\n');
        expect((await operation(f.sessionId)).resultSha).toBe(first.resultSha);
        expect(f.state.exports).toBe(1);
        break;
      }
      default: throw new Error(`Unexpected mutation ${mutation.name}`);
    }
  };

  await expect(probe(f, f.build(mutant))).rejects.toMatchObject({ name: 'AssertionError' });
  const keeper = await nativeCorrectionFixture();
  await probe(keeper, keeper.build());
});
