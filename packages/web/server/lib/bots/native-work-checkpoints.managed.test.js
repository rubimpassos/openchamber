import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { splitCheckpointHostFixture } from './native-work-checkpoints.split-host.test-support.js';
import { managedCheckpointTools } from './native-work-checkpoints.managed.test-support.js';
import { regressionTest } from '../agent-server/bot-service-native-checkpoint.test-support.js';
import { removeTestHosts } from '../spaces/code-in-bait.js';

afterEach(() => { vi.unstubAllEnvs(); removeTestHosts(); });

it.each(['pr', 'merge'])('registers only checkpoint for initial and resumed split %s work and delivers both phases', async (access) => {
  const f = await splitCheckpointHostFixture({ access });
  const managed = await managedCheckpointTools(f);
  const created = f.state.requests.find((entry) =>
    entry.method === 'POST' && entry.path === '/api/session' && entry.body.id === f.root.sessionId);
  expect(managed.visible(created.body.permissions)).toEqual(['openchamber_checkpoint']);
  const tool = managed.tools.find((entry) => entry.name === 'openchamber_checkpoint');
  expect(tool.input).toEqual({ type: 'object', properties: {
    phase: expect.objectContaining({ type: 'string', enum: ['regression', 'fix'] }),
  }, required: ['phase'], additionalProperties: false });

  const record = f.state.sessions.get(f.root.sessionId);
  record.permissions = [];
  await f.host.pullWorkDelegation(f.space.id, f.root.sessionId, async () => {});
  expect(managed.visible(record.permissions)).toEqual(['openchamber_checkpoint']);
  const pending = Promise.withResolvers();
  f.state.onWorkPending = () => pending.resolve();
  f.write('calculator.test.cjs', regressionTest);
  const regressionCall = managed.call({ phase: 'regression' });
  await pending.promise;
  await f.host.pullWorkDelegation(f.space.id, f.root.sessionId, async () => {});
  const regression = await regressionCall;
  expect(regression).toMatchObject({ ok: true, action: 'work.checkpoint',
    data: { phase: 'regression' } });
  const fixedPending = Promise.withResolvers();
  f.state.onWorkPending = () => fixedPending.resolve();
  f.write('calculator.cjs', 'module.exports = (a, b) => a + b;\n');
  const fixCall = managed.call({ phase: 'fix' }, { sessionID: f.root.sessionId, id: 'checkpoint_fix' });
  await fixedPending.promise;
  await f.host.pullWorkDelegation(f.space.id, f.root.sessionId, async () => {});
  expect(await fixCall).toMatchObject({ ok: true, data: {
    phase: 'fix', parentSha: regression.data.resultSha,
  } });
  expect(f.counters).toMatchObject({ snapshots: 2, ordinary: 0, proofs: 0 });
});

it.each([
  { phase: 'later' }, { phase: 'regression', action: 'git.push' },
  { phase: 'regression', sessionId: 'ses_other' }, { phase: 'regression', callId: 'another' },
  { phase: 'regression', parameters: { phase: 'fix' } },
])('refuses unsupported model checkpoint input %# before writing either inbox', async (input) => {
  const f = await splitCheckpointHostFixture();
  const managed = await managedCheckpointTools(f);
  expect(await managed.call(input)).toMatchObject({ ok: false });
  expect(fs.existsSync(path.join(f.dataDir, '../space-child/bots/work-space-inbox'))).toBe(false);
  expect(fs.existsSync(path.join(f.dataDir, '../space-child/bots/isolated-tool-inbox'))).toBe(false);
  expect(f.counters.snapshots).toBe(0);
});
