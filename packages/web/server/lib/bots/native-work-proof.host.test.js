import { afterEach, expect, it } from 'vitest';
import { removeTestHosts } from '../spaces/code-in-bait.js';
import { createBotsConfig } from './config.js';
import { createHostFixture } from './host.test-support.js';
import { cleanupNativeCorrections, SPACE_ID } from './native-work-correction.test-support.js';
import { nativeProofFixture } from './native-work-proof.test-support.js';

const hosts = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.close();
  await cleanupNativeCorrections();
  removeTestHosts();
});

async function fixture() {
  const f = await nativeProofFixture();
  const composition = await createHostFixture({
    repositoryFixture: { root: f.host.root, dataDir: f.dataDir, project: f.project },
    getSpacesHost: () => ({ journey: f.journey, manager: { ...f.manager, ...f.proofHost.manager } }),
    fetchImpl: async () => { throw new Error('Provider access is outside this local fixture'); },
  });
  hosts.push(composition);
  const config = createBotsConfig({ dataDir: f.dataDir, projectConfigRuntime: composition.projectConfigRuntime });
  await config.createDefinition(f.state.bot, 0);
  await composition.host.start();
  const editBot = async (change) => {
    const current = await config.readDefinitions([f.project.id]);
    await config.saveDefinitions(current.definitions.map((bot) => ({ ...bot, ...change })), current.revision);
  };
  return { ...f, composition, editBot };
}

it('proves through the actual private host with its current configured command and exact captured work', async () => {
  const f = await fixture();
  const primary = f.primaryState();
  const configured = { command: process.execPath, args: ['--no-warnings', '--test', '{files}'] };
  f.state.afterExport = async (result) => { await f.editBot({ proof: configured }); return result; };

  const result = await f.composition.host.proveNativeWork(f.sessionId);

  expect(result).toMatchObject({
    resultSha: f.fixSha, association: { spaceId: SPACE_ID, source: f.state.placement.source },
    execution: f.state.placement.capture, configuration: configured,
    snapshot: { headSha: f.fixSha, testSha: f.testSha, fixSha: f.fixSha, testFiles: ['calc.test.cjs'] },
    proof: { status: 'passed', testSha: f.testSha, fixSha: f.fixSha, command: process.execPath,
      args: ['--no-warnings', '--test', 'calc.test.cjs'], testExitCode: 1, fixExitCode: 0 },
  });
  expect(f.observations().map(({ head, value }) => ({ head, value }))).toEqual([
    { head: f.testSha, value: -1 }, { head: f.fixSha, value: 5 },
  ]);
  expect(f.proofState.executions).toBe(1);
  expect(f.state.exports).toBe(1);
  expect(f.primaryState()).toEqual(primary);
  expect(f.composition.host.runtime).not.toHaveProperty('proveNativeWork');
});

it.each(['absent', 'read'])('refuses %s work through the actual private host before proof or export', async (change) => {
  const f = await fixture();
  if (change === 'read') await f.editBot({ projects: { project: 'read' } });

  await expect(f.composition.host.proveNativeWork(change === 'absent' ? 'ses_absent' : f.sessionId))
    .rejects.toMatchObject({ code: change === 'absent' ? 'BOT_WORK_SCOPE_MISMATCH' : 'BOT_PROJECT_ACCESS_REQUIRED' });

  expect(f.proofState.executions).toBe(0);
  expect(f.state.exports).toBe(0);
  expect(f.observations()).toEqual([]);
});

it('refuses passed proof when the actual private Bot definition changes during execution', async () => {
  const f = await fixture();
  f.proofState.afterExec = async () => {
    await f.editBot({ proof: { command: process.execPath, args: ['--test', 'another.test.cjs'] } });
  };

  await expect(f.composition.host.proveNativeWork(f.sessionId)).rejects.toMatchObject({ code: 'BOT_NATIVE_PROOF_CHANGED' });

  expect(f.observations().map(({ head, value }) => ({ head, value }))).toEqual([
    { head: f.testSha, value: -1 }, { head: f.fixSha, value: 5 },
  ]);
  expect(f.proofState.executions).toBe(1);
});
