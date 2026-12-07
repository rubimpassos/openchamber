import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';
import { hostState, removeTestHosts } from '../spaces/code-in-bait.js';
import { regressionTest, runCalculator } from '../agent-server/bot-service-native-checkpoint.test-support.js';
import { splitCheckpointHostFixture } from './native-work-checkpoints.split-host.test-support.js';
import { cleanups } from '../agent-server/bot-service-main.test-support.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { fixture as splitHostFixture } from './host-split.test-support.js';
import { botGit } from './production-git.js';

afterAll(removeTestHosts);

const observedRegression = `
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const head = execFileSync('/usr/bin/git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (process.env.BOT_NATIVE_PROOF_OBSERVATIONS) fs.appendFileSync(process.env.BOT_NATIVE_PROOF_OBSERVATIONS, JSON.stringify({
  head, value: require('./calculator.cjs')(2, 3),
}) + '\\n');
` + regressionTest;

it('mounts ordered split checkpoints, recovers their sealed fix and proves the exact calculator snapshots', async () => {
  const f = await splitCheckpointHostFixture();
  const before = f.requests.filter(({ operation }) => operation.startsWith('native-checkout-')).length;
  await expect(f.host.correctNativeWork(f.root.sessionId))
    .rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_UNAVAILABLE' });
  expect(f.requests.filter(({ operation }) => operation.startsWith('native-checkout-'))).toHaveLength(before);
  const ledger = path.join(f.ledgerFile, `${digestMutationInput({ sessionId: f.root.sessionId })}.json`);
  expect(fs.existsSync(ledger)).toBe(false);
  f.write('calculator.test.cjs', observedRegression);
  expect((await f.run()).code).toBe(1);

  const regression = await f.checkpoint('regression');
  f.write('calculator.cjs', 'module.exports = (a, b) => a + b;\n');
  const fixed = await f.checkpoint('fix');
  const rename = fsp.rename.bind(fsp);
  const interruption = vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
    if (to === `${f.sourceDirectory}.json` && JSON.parse(fs.readFileSync(from, 'utf8')).state === 'ready') {
      throw Object.assign(new Error('Controlled adoption finalization interruption'), { code: 'EIO' });
    }
    return rename(from, to);
  });
  try {
    await expect(f.host.correctNativeWork(f.root.sessionId)).rejects.toMatchObject({ code: 'BOT_EXECUTION_FAILED' });
  } finally { interruption.mockRestore(); }
  expect(JSON.parse(fs.readFileSync(`${f.sourceDirectory}.json`, 'utf8')).state).toBe('adopting');
  const beforeRecovery = f.requests.length;
  const corrected = await f.host.correctNativeWork(f.root.sessionId);

  expect(fixed.parentSha).toBe(regression.resultSha);
  expect((await f.run()).code).toBe(0);
  expect(corrected).toMatchObject({ resultSha: fixed.resultSha,
    snapshot: { headSha: fixed.resultSha, testSha: regression.resultSha, fixSha: fixed.resultSha } });
  expect(await f.git(['rev-parse', 'HEAD'])).toBe(`${fixed.resultSha}\n`);
  expect((await runCalculator(f.sourceDirectory)).code).toBe(0);
  expect(fs.readFileSync(path.join(f.sourceDirectory, 'calculator.cjs'), 'utf8')).toBe('module.exports = (a, b) => a + b;\n');
  expect(f.counters).toMatchObject({ snapshots: 2, ordinary: 0 });
  expect(f.requests.slice(beforeRecovery).filter(({ operation }) => operation === 'native-checkout-resolve')).toEqual([]);
  const configuration = { command: process.execPath, args: ['--no-warnings', '--test', '{files}'] };
  await f.updateBot((bot) => ({ ...bot, proof: configuration }));
  f.write('calculator.cjs', 'module.exports = () => 99;\n');
  const spaceState = async () => ({ head: await botGit(f.inside, ['rev-parse', 'HEAD']),
    index: fs.readFileSync(path.join(f.inside, '.git/index')),
    code: fs.readFileSync(path.join(f.inside, 'calculator.cjs')),
    test: fs.readFileSync(path.join(f.inside, 'calculator.test.cjs')) });
  const beforeProof = await spaceState();
  const primary = hostState(f.project.path);

  const proved = await f.host.proveNativeWork(f.root.sessionId);

  expect(proved).toMatchObject({ resultSha: fixed.resultSha, configuration,
    execution: { spaceId: f.space.id, directory: f.binding.directory },
    proof: { status: 'passed', testSha: regression.resultSha, fixSha: fixed.resultSha,
      command: process.execPath, args: ['--no-warnings', '--test', 'calculator.test.cjs'],
      testExitCode: 1, fixExitCode: 0 } });
  expect(f.observations()).toEqual([{ head: regression.resultSha, value: -1 }, { head: fixed.resultSha, value: 5 }]);
  expect(f.counters).toMatchObject({ snapshots: 2, ordinary: 0, proofs: 1 });
  expect(await spaceState()).toEqual(beforeProof);
  expect(hostState(f.project.path)).toEqual(primary);
  expect(f.host.runtime).not.toHaveProperty('proveNativeWork');
});

it('refuses an absent snapshot capability before creating a split ledger', async () => {
  const f = await splitCheckpointHostFixture();
  delete f.currentHost.journey.snapshotNativeCheckpoint;
  f.write('calculator.test.cjs', regressionTest);

  await expect(f.checkpoint('regression')).rejects.toMatchObject({ code: 'BOT_NATIVE_CHECKPOINT_UNAVAILABLE' });

  expect(fs.existsSync(f.ledgerFile)).toBe(false);
  expect(f.counters).toMatchObject({ snapshots: 0, ordinary: 0 });
});

it('retains an uncertain split snapshot without exporting or adopting another candidate', async () => {
  const f = await splitCheckpointHostFixture();
  f.write('calculator.test.cjs', regressionTest);
  const head = await f.git(['rev-parse', 'HEAD']);
  f.counters.afterSnapshot = async () => { throw new Error('Controlled lost checkpoint reply'); };
  await expect(f.checkpoint('regression')).rejects.toThrow('Controlled lost checkpoint reply');
  const ledger = path.join(f.ledgerFile, `${digestMutationInput({ sessionId: f.root.sessionId })}.json`);
  const retained = fs.readFileSync(ledger);

  await expect(f.checkpoint('regression')).rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_EXPORT_UNSETTLED' });
  await expect(f.host.correctNativeWork(f.root.sessionId)).rejects.toMatchObject({ code: 'BOT_NATIVE_CHECKPOINT_INCOMPLETE' });

  expect(fs.readFileSync(ledger)).toEqual(retained);
  expect(await f.git(['rev-parse', 'HEAD'])).toBe(head);
  expect(f.counters).toMatchObject({ snapshots: 1, ordinary: 0 });
});

it('re-admits settled split inbox delivery without taking another snapshot or entering correction', async () => {
  const f = await splitCheckpointHostFixture();
  f.write('calculator.test.cjs', regressionTest);
  const pending = Promise.withResolvers();
  f.state.onWorkPending = () => pending.resolve();
  const controller = new AbortController();
  const outcome = f.child.handleTool({ sessionId: f.root.sessionId, callId: 'checkpoint_regression',
    action: 'work.checkpoint', input: { phase: 'regression' } }, { signal: controller.signal })
    .then((value) => ({ value }), (error) => ({ error }));
  cleanups.push(async () => { controller.abort(); await outcome; });
  await pending.promise;
  f.state.fault = 'settlement';
  await expect(f.host.pullWorkDelegation(f.space.id, f.root.sessionId, async () => {})).rejects.toThrow();
  const ledger = fs.readdirSync(f.ledgerFile).find((name) => name.endsWith('.json'));
  const retained = fs.readFileSync(path.join(f.ledgerFile, ledger));
  const reads = () => f.requests.filter(({ operation }) =>
    operation === 'native-checkout-read-checkpoint' || operation === 'native-checkout-inspect').length;
  const beforeReplay = reads();
  f.state.fault = null;
  await f.updateBot((bot) => ({ ...bot, projects: { [f.project.id]: 'read' } }));
  await expect(f.host.pullWorkDelegation(f.space.id, f.root.sessionId, async () => {}))
    .rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  await f.updateBot((bot) => ({ ...bot, projects: { [f.project.id]: 'pr' } }));

  await f.host.pullWorkDelegation(f.space.id, f.root.sessionId, async () => {});

  expect(await outcome).toMatchObject({ value: { phase: 'regression' } });
  expect(fs.readFileSync(path.join(f.ledgerFile, ledger))).toEqual(retained);
  expect(f.counters).toMatchObject({ snapshots: 1, ordinary: 0 });
  expect(reads()).toBe(beforeReplay);
});

it.each(['read', 'unavailable'])('refuses mounted split proof with %s authority before executing the captured command', async (change) => {
  const f = await splitCheckpointHostFixture();
  f.write('calculator.test.cjs', regressionTest);
  await f.checkpoint('regression');
  f.write('calculator.cjs', 'module.exports = (a, b) => a + b;\n');
  await f.checkpoint('fix');
  await f.updateBot((bot) => ({ ...bot, proof: { command: process.execPath, args: ['--test', '{files}'] },
    projects: { [f.project.id]: change === 'read' ? 'read' : 'pr' } }));
  if (change === 'unavailable') f.state.available = false;

  await expect(f.host.proveNativeWork(f.root.sessionId)).rejects.toMatchObject({
    code: change === 'read' ? 'BOT_PROJECT_ACCESS_REQUIRED' : 'BOT_ISOLATION_UNAVAILABLE',
  });

  expect(f.counters).toMatchObject({ snapshots: 2, ordinary: 0, proofs: 0 });
  expect(f.observations()).toEqual([]);
});

it('retains unavailable proof when the split upstream capability is unmounted', async () => {
  const f = await splitHostFixture({ splitMain: false });

  await expect(f.host.proveNativeWork('ses_unknown')).rejects.toMatchObject({ code: 'BOT_NATIVE_PROOF_UNAVAILABLE' });
});
