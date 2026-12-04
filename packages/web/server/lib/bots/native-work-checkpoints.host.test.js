import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { removeTestHosts } from '../spaces/code-in-bait.js';
import { cleanupNativeCorrections, SPACE_ID } from './native-work-correction.test-support.js';
import { calculatorFix, calculatorRegression, nativeCheckpointHostFixture } from './native-work-checkpoints.host.test-support.js';

const hosts = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.close();
  await cleanupNativeCorrections();
  removeTestHosts();
});

async function fixture() {
  const f = await nativeCheckpointHostFixture();
  hosts.push(f.composition);
  return f;
}

it('authors ordered checkpoints through the private host and proves the retained calculator fix', async () => {
  const f = await fixture();
  const primary = f.primaryState();
  f.write('value.test.js', 'staged calculator draft\n');
  f.insideGit(['add', 'value.test.js']);
  f.write('value.test.js', calculatorRegression);
  const regressionState = f.insideState();

  const regression = await f.composition.host.checkpointNativeWork(f.sessionId, 'regression');
  expect(f.insideState()).toEqual(regressionState);
  f.write('value.js', calculatorFix);
  const fixState = f.insideState();
  const fix = await f.composition.host.checkpointNativeWork(f.sessionId, 'fix');
  expect(f.insideState()).toEqual(fixState);
  f.write('value.js', 'export const value = 99;\n');
  const laterState = f.insideState();
  const result = await f.composition.host.proveNativeWork(f.sessionId);

  expect(regression.parentSha).toBe(f.baseSha);
  expect(fix.parentSha).toBe(regression.resultSha);
  expect(result).toMatchObject({
    resultSha: fix.resultSha, association: { spaceId: SPACE_ID, source: f.state.placement.source },
    execution: f.state.placement.capture, configuration: f.configuration,
    snapshot: { headSha: fix.resultSha, testSha: regression.resultSha, fixSha: fix.resultSha, testFiles: ['value.test.js'] },
    proof: { status: 'passed', testSha: regression.resultSha, fixSha: fix.resultSha,
      command: process.execPath, args: ['--test', 'value.test.js'], testExitCode: 1, fixExitCode: 0 },
  });
  expect(f.observations()).toEqual([{ head: regression.resultSha, value: 1 }, { head: fix.resultSha, value: 5 }]);
  expect(fs.readFileSync(path.join(f.checkout.directory, 'value.js'), 'utf8')).toBe(calculatorFix);
  expect(fs.readFileSync(path.join(f.checkout.directory, 'value.test.js'), 'utf8')).toBe(calculatorRegression);
  expect(f.checkpointState).toMatchObject({ snapshots: 2, proofs: 1 });
  expect(f.state.exports).toBe(0);
  expect(f.state.applyDescriptions).toBe(0);
  expect(f.insideState()).toEqual(laterState);
  expect(f.primaryState()).toEqual(primary);
  expect(f.composition.host.runtime).not.toHaveProperty('checkpointNativeWork');
});
