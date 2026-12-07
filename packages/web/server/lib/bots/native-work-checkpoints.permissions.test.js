import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { fixture } from './host-split.test-support.js';
import { fixture as agentFixture } from './split-owner-agent.test-support.js';
import { splitCheckpointHostFixture } from './native-work-checkpoints.split-host.test-support.js';
import { managedCheckpointTools } from './native-work-checkpoints.managed.test-support.js';
import { cleanups } from '../agent-server/bot-service-main.test-support.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { removeTestHosts } from '../spaces/code-in-bait.js';

afterEach(() => { vi.unstubAllEnvs(); removeTestHosts(); });

it.each(['read', 'missing-capability'])('withholds checkpoint in initial and resumed %s profiles', async (mode) => {
  const f = await fixture({ nativeCheckout: true, withWorkInbox: true });
  await f.updateBot((bot) => ({ ...bot,
    projects: { [f.project.id]: mode === 'read' ? 'read' : 'pr' } }));
  if (mode !== 'missing-capability') f.getSpacesHost().journey.snapshotNativeCheckpoint = async () => {
    throw new Error('A refused profile must never request a snapshot');
  };
  const { outcome } = await f.start({ prompt: 'Read the calculator.' });
  await f.host.start();
  await f.host.splitMain.drain();
  const { value: root, error } = await outcome;
  expect(error).toBeUndefined();
  const managed = await managedCheckpointTools({ ...f, root });
  expect(managed.visible([])).not.toContain('openchamber_checkpoint');
  const created = f.state.requests.find((entry) => entry.method === 'POST' && entry.path === '/api/session');
  expect(managed.visible(created.body.permissions)).toEqual([]);
  if (mode === 'read') await f.updateBot((bot) => ({ ...bot, projects: { [f.project.id]: 'pr' } }));
  await f.host.pullWorkDelegation(f.space.id, root.sessionId, async () => {});
  expect(managed.visible(f.state.sessions.get(root.sessionId).permissions)).toEqual([]);
});

it('keeps main and non-Space correction work outside the checkpoint tool profile', async () => {
  const f = await agentFixture();
  f.bot.projects.work = 'pr';
  const { outcome } = await f.start();
  await f.owner.wake(f.main.sessionId);
  await f.owner.drain();
  const { value: root, error } = await outcome;
  expect(error).toBeUndefined();
  const managed = await managedCheckpointTools({ ...f, root });
  expect(managed.visible(f.sessions.get(f.main.sessionId).permissions)).not.toContain('openchamber_checkpoint');
  expect(managed.visible(f.sessions.get(root.sessionId).permissions)).toEqual([]);
});

it.each(['capability', 'access', 'Space', 'main'])('refuses resumed checkpoint admission after loss of %s', async (change) => {
  const f = await splitCheckpointHostFixture();
  const managed = await managedCheckpointTools(f);
  const record = f.state.sessions.get(f.root.sessionId);
  expect(managed.visible(record.permissions)).toEqual(['openchamber_checkpoint']);
  switch (change) {
    case 'capability': delete f.currentHost.journey.snapshotNativeCheckpoint; break;
    case 'access': await f.updateBot((bot) => ({ ...bot, projects: { [f.project.id]: 'read' } })); break;
    case 'Space': f.space.state = 'stopped'; break;
    case 'main': f.sessions.get(f.main.sessionId).time = { archived: 1 }; break;
    default: throw new Error(`Unexpected admission change ${change}`);
  }
  if (change !== 'capability') {
    await expect(f.host.pullWorkDelegation(f.space.id, f.root.sessionId, async () => {})).rejects.toThrow();
  } else {
    await f.host.pullWorkDelegation(f.space.id, f.root.sessionId, async () => {});
    expect(managed.visible(record.permissions)).toEqual([]);
  }
  expect(f.counters).toMatchObject({ snapshots: 0, ordinary: 0, proofs: 0 });
});

it('withholds checkpoint from auxiliaries and refuses their requests before writing an inbox', async () => {
  const f = await splitCheckpointHostFixture();
  const managed = await managedCheckpointTools(f);
  const pending = Promise.withResolvers();
  f.state.onWorkPending = () => pending.resolve();
  const controller = new AbortController();
  const outcome = f.child.delegate({ sessionId: f.root.sessionId, callId: 'auxiliary',
    parameters: { prompt: 'Read the calculator.', ownWork: true } }, controller.signal)
    .then((value) => ({ value }), (error) => ({ error }));
  cleanups.push(async () => { controller.abort(); await outcome; });
  await pending.promise;
  await f.host.pullWorkDelegation(f.space.id, f.root.sessionId, async () => {});
  const { value: auxiliary, error } = await outcome;
  expect(error).toBeUndefined();
  expect(managed.visible(f.state.sessions.get(auxiliary.sessionId).permissions)).toEqual([]);
  expect(await managed.call({ phase: 'regression' }, { sessionID: auxiliary.sessionId, id: 'aux_checkpoint' }))
    .toMatchObject({ ok: false });
  expect(f.counters.snapshots).toBe(0);
}, 60_000);

it('withholds checkpoint when the retained root points to another current main', async () => {
  const f = await splitCheckpointHostFixture();
  const file = path.join(f.dataDir, 'bots/work-sessions', `${digestMutationInput({ sessionId: f.root.sessionId })}.json`);
  const binding = JSON.parse(await fs.readFile(file, 'utf8'));
  await fs.writeFile(file, JSON.stringify({ ...binding, mainSessionId: 'ses_other', parentSessionId: 'ses_other' }));
  await expect(f.host.pullWorkDelegation(f.space.id, f.root.sessionId, async () => {})).rejects.toThrow();
  expect(f.counters.snapshots).toBe(0);
});
