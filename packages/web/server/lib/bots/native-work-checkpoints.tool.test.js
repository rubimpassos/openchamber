import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { removeTestHosts } from '../spaces/code-in-bait.js';
import { cleanupNativeCorrections, SPACE_ID } from './native-work-correction.test-support.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { calculatorFix, calculatorRegression } from './native-work-checkpoints.host.test-support.js';
import { nativeCheckpointToolFixture } from './native-work-checkpoints.tool.test-support.js';

const fixtures = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) await f.close();
  await cleanupNativeCorrections();
  removeTestHosts();
});
async function fixture() {
  const f = await nativeCheckpointToolFixture();
  fixtures.push(f);
  return f;
}

it('seals both phases through the managed Bot callback and replays the exact retained result', async () => {
  const f = await fixture();
  const primary = f.primaryState();
  f.write('value.test.js', calculatorRegression);

  const regression = await f.call('regression');
  expect(regression).toMatchObject({ ok: true, data: { phase: 'regression', parentSha: f.baseSha } });
  f.write('value.js', calculatorFix);
  const fix = await f.call('fix');
  expect(fix).toMatchObject({ ok: true, data: { phase: 'fix', parentSha: regression.data.resultSha } });
  f.write('value.js', 'export const value = 99;\n');
  await f.reopenChild();
  expect(await f.call('regression')).toEqual(regression);
  expect(await f.call('fix')).toEqual(fix);

  expect(f.checkpointState.snapshots).toBe(2);
  expect(f.toolState.settlements).toBe(2);
  expect(f.toolState.pending).toEqual([]);
  expect(f.primaryState()).toEqual(primary);
  expect(f.state.exports).toBe(0);
});

it('replays a retained host checkpoint after settlement delivery fails', async () => {
  const f = await fixture();
  f.write('value.test.js', calculatorRegression);
  f.toolState.failSettlement = true;

  expect(await f.call('regression')).toMatchObject({ ok: false });
  const replay = await f.call('regression');

  expect(replay).toMatchObject({ ok: true, data: { phase: 'regression', parentSha: f.baseSha } });
  expect(f.checkpointState.snapshots).toBe(1);
  expect(f.toolState.settlements).toBe(1);
});

it('refuses read-only work before creating a checkpoint ledger or snapshot', async () => {
  const f = await fixture();
  f.write('value.test.js', calculatorRegression);
  await f.editBot({ projects: { project: 'read' } });

  expect(await f.call('regression')).toMatchObject({ ok: false });

  expect(f.toolState.replies).toEqual([{ ok: false,
    error: { code: 'BOT_PROJECT_ACCESS_REQUIRED', status: 403, state: 'needs-you' } }]);
  expect(f.checkpointState.snapshots).toBe(0);
  expect(fs.existsSync(path.join(f.dataDir, 'bots/native-work-correction'))).toBe(false);
});

it.each(['absent', 'space', 'auxiliary'])('refuses %s provenance before reading the child inbox', async (change) => {
  const f = await fixture();
  let sessionId = f.sessionId;
  let spaceId = SPACE_ID;
  switch (change) {
    case 'absent': sessionId = 'ses_absent'; break;
    case 'space': spaceId = 'f0'.repeat(6); break;
    case 'auxiliary': {
      const file = path.join(f.dataDir, 'bots/work-sessions', `${digestMutationInput({ sessionId })}.json`);
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), role: 'auxiliary' }));
      break;
    }
    default: throw new Error(`Unknown fixture change ${change}`);
  }

  await expect(f.composition.host.pullWorkDelegation(spaceId, sessionId, async () => {}))
    .rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });

  expect(f.toolState.reads).toBe(0);
  expect(f.checkpointState.snapshots).toBe(0);
  expect(fs.existsSync(path.join(f.dataDir, 'bots/native-work-correction'))).toBe(false);
});

it.each([
  { phase: 'later' },
  { phase: 'regression', operationId: 'extra' },
  { phase: 'regression', sessionId: 'ses_another' },
  { phase: 'regression', projectId: 'another' },
])('refuses unsupported checkpoint parameters %# before waking the host', async (input) => {
  const f = await fixture();

  const result = await f.runtime.execute({ tool: 'openchamber_bot', sessionID: f.sessionId, callID: 'call_invalid',
    input: { action: 'work.checkpoint', ...input } });

  expect(result.ok).toBe(false);
  expect(f.toolState.reads).toBe(0);
  expect(f.checkpointState.snapshots).toBe(0);
});

it('refuses an absent managed call identity and direct host Bot submission', async () => {
  const f = await fixture();

  expect(await f.runtime.execute({ tool: 'openchamber_bot', sessionID: f.sessionId,
    input: { action: 'work.checkpoint', phase: 'regression' } })).toMatchObject({ ok: false });
  await expect(f.composition.host.handleTool({ sessionId: f.sessionId, callId: 'host_call',
    action: 'work.checkpoint', input: { phase: 'regression' } })).rejects.toMatchObject({ code: 'BOT_WORK_SPACE_REQUIRED' });

  expect(f.toolState.reads).toBe(0);
  expect(f.checkpointState.snapshots).toBe(0);
});

it('drains an admitted settlement before host shutdown returns and refuses later admission', async () => {
  const f = await fixture();
  f.write('value.test.js', calculatorRegression);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.toolState.afterSettle = () => { entered.resolve(); return release.promise; };
  const call = f.call('regression');
  await entered.promise;
  let stopped = false;
  const stop = f.composition.host.stop().then(() => { stopped = true; });
  try {
    await expect(f.composition.host.pullWorkDelegation(SPACE_ID, f.sessionId, async () => {}))
      .rejects.toMatchObject({ code: 'BOT_HOST_NOT_READY' });
    expect(stopped).toBe(false);
  } finally { release.resolve(); }

  expect(await call).toMatchObject({ ok: true });
  await stop;
  expect(stopped).toBe(true);
  expect(f.checkpointState.snapshots).toBe(1);
});
