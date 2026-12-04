import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { removeTestHosts } from '../spaces/code-in-bait.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { createBotsConfig } from './config.js';
import { createHostFixture } from './host.test-support.js';
import { botGit } from './production-git.js';
import { cleanupNativeCorrections, nativeCorrectionFixture } from './native-work-correction.test-support.js';

const hosts = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const host of hosts.splice(0)) await host.close();
  await cleanupNativeCorrections();
  removeTestHosts();
});

async function fixture(access = 'pr') {
  const f = await nativeCorrectionFixture(access);
  const host = await createHostFixture({
    repositoryFixture: { root: f.host.root, dataDir: f.dataDir, project: f.project },
    getSpacesHost: () => ({ journey: f.journey, manager: f.manager }),
    fetchImpl: async () => { throw new Error('Provider access is outside this local fixture'); },
  });
  hosts.push(host);
  const config = createBotsConfig({ dataDir: f.dataDir, projectConfigRuntime: host.projectConfigRuntime });
  await config.createDefinition(f.state.bot, 0);
  await host.host.start();
  const editBot = async (change) => {
    const current = await config.readDefinitions([f.project.id]);
    await config.saveDefinitions(current.definitions.map((bot) => ({ ...bot, ...change })), current.revision);
  };
  return { ...f, composition: host, editBot };
}

it.each(['pr', 'merge'])('corrects recorded %s work through the private production host owner', async (access) => {
  const f = await fixture(access);
  const primary = f.primaryState();
  fs.writeFileSync(path.join(f.inside, 'value.js'), 'export const value = 2;\n');

  const result = await f.composition.host.correctNativeWork(f.sessionId);

  expect(result.resultSha).toBe(f.state.exported.result);
  expect(result.association.source).toEqual(f.state.placement.source);
  expect(result.snapshot.diff).toContain('+export const value = 2;');
  expect(await botGit(f.checkout.directory, ['rev-parse', 'HEAD'])).toBe(`${result.resultSha}\n`);
  expect(f.primaryState()).toEqual(primary);
  expect(f.state.exports).toBe(1);
});

it.each(['intent', 'finalization'])('reconstructs actual host admission after interrupted adoption %s without resolving or exporting again', async (phase) => {
  const f = await fixture();
  const primary = f.primaryState();
  fs.writeFileSync(path.join(f.inside, 'value.js'), 'export const value = 2;\n');
  const file = `${f.checkout.directory}.json`;
  const rename = fsPromises.rename.bind(fsPromises);
  const interruption = Object.assign(new Error('Interrupted native owner write'), { code: 'EIO' });
  const spy = vi.spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
    if (to === file) {
      const record = JSON.parse(fs.readFileSync(from, 'utf8'));
      if (phase === 'intent' && record.state === 'adopting') { await rename(from, to); throw interruption; }
      if (phase === 'finalization' && record.state === 'ready') throw interruption;
    }
    return rename(from, to);
  });
  await expect(f.composition.host.correctNativeWork(f.sessionId)).rejects.toBe(interruption);
  spy.mockRestore();
  const resultSha = f.state.exported.result;
  const retained = JSON.parse(fs.readFileSync(file, 'utf8'));
  expect(retained).toMatchObject({ state: 'adopting', adoption: { resultSha } });
  await expect(f.checkouts.resolve(f.request)).rejects.toMatchObject({ code: 'BOT_WORKTREE_CREATE_UNSETTLED' });
  await expect(f.placement.reuse(f.scope)).rejects.toMatchObject({ code: 'BOT_WORKTREE_CREATE_UNSETTLED' });
  await f.composition.host.stop();
  const fresh = f.composition.buildHost();
  try {
    await fresh.start();
    fs.writeFileSync(path.join(f.inside, 'value.js'), 'later Space work must remain inside\n');
    await f.editBot({ projects: {} });
    await expect(fresh.correctNativeWork(f.sessionId)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(retained);
    await f.editBot({ projects: { project: 'pr' } });

    const result = await fresh.correctNativeWork(f.sessionId);

    expect(result.resultSha).toBe(resultSha);
    expect(result.snapshot.diff).toContain('+export const value = 2;');
    expect(f.state.exports).toBe(1);
    expect(f.primaryState()).toEqual(primary);
  } finally { await fresh.stop(); }
});

it('rechecks the actual definition after export under checkout admission and retains that candidate', async () => {
  const f = await fixture();
  fs.writeFileSync(path.join(f.inside, 'value.js'), 'export const value = 2;\n');
  f.state.afterExport = async (value) => { await f.editBot({ projects: { project: 'read' } }); return value; };

  await expect(f.composition.host.correctNativeWork(f.sessionId)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });

  expect(await botGit(f.checkout.directory, ['rev-parse', 'HEAD'])).toBe(`${f.baseSha}\n`);
  await f.editBot({ projects: { project: 'merge' } });
  fs.writeFileSync(path.join(f.inside, 'value.js'), 'different current Space work\n');
  const result = await f.composition.host.correctNativeWork(f.sessionId);
  expect(result.resultSha).toBe(f.state.exported.result);
  expect(f.state.exports).toBe(1);
});

it.each([
  ['absent', 'BOT_WORK_SCOPE_MISMATCH'],
  ['read', 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['revoked', 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['disabled', 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['unregistered', 'agent_project_unregistered'],
  ['registered-id', 'BOT_WORK_SCOPE_MISMATCH'],
  ['registered-path', 'agent_project_unregistered'],
  ['auxiliary', 'BOT_WORK_SCOPE_MISMATCH'],
  ['work-space', 'BOT_WORK_SCOPE_MISMATCH'],
  ['missing-placement', 'BOT_WORK_SPACE_BINDING_REQUIRED'],
  ['source-directory', 'BOT_WORK_SCOPE_MISMATCH'],
  ['project-source', 'BOT_WORK_SPACE_SCOPE_MISMATCH'],
])('refuses actual stored %s correction scope before export', async (change, code) => {
  const f = await fixture();
  const primary = f.primaryState();
  let sessionId = f.sessionId;
  const workFile = path.join(f.dataDir, 'bots/work-sessions', `${digestMutationInput({ sessionId })}.json`);
  const placementFile = path.join(f.dataDir, 'bots/work-space-placement',
    `${digestMutationInput({ rootSessionId: sessionId })}.json`);
  const work = JSON.parse(fs.readFileSync(workFile, 'utf8'));
  const placement = JSON.parse(fs.readFileSync(placementFile, 'utf8'));
  switch (change) {
    case 'absent': sessionId = 'ses_absent'; break;
    case 'read': await f.editBot({ projects: { project: 'read' } }); break;
    case 'revoked': await f.editBot({ projects: {} }); break;
    case 'disabled': await f.editBot({ enabled: false }); break;
    case 'unregistered': f.composition.state.projects = []; break;
    case 'registered-id': f.composition.state.projects = [{ ...f.project, id: 'other' }]; break;
    case 'registered-path': f.composition.state.projects = [{ ...f.project, path: f.checkout.directory }]; break;
    case 'auxiliary':
      sessionId = `${sessionId}_auxiliary`;
      fs.writeFileSync(path.join(path.dirname(workFile), `${digestMutationInput({ sessionId })}.json`),
        JSON.stringify({ ...work, sessionId, parentSessionId: f.sessionId, role: 'auxiliary' }));
      break;
    case 'work-space':
      fs.writeFileSync(workFile, JSON.stringify({ ...work, space: { ...work.space, spaceId: 'ff'.repeat(6) } }));
      break;
    case 'missing-placement': fs.rmSync(placementFile); break;
    case 'source-directory':
      fs.writeFileSync(placementFile, JSON.stringify({ ...placement, sourceDirectory: path.join(f.host.root, 'another-checkout') }));
      break;
    case 'project-source':
      fs.writeFileSync(placementFile, JSON.stringify({ ...placement,
        source: { kind: 'project', directory: f.directory }, sourceDirectory: f.directory }));
      break;
    default: throw new Error(`Unknown scope case ${change}`);
  }

  await expect(f.composition.host.correctNativeWork(sessionId)).rejects.toMatchObject({ code });

  expect(f.state.exports).toBe(0);
  expect(f.primaryState()).toEqual(primary);
});
