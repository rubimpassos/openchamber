import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { removeTestHosts } from '../spaces/code-in-bait.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { createBotChatSessions } from './chat-sessions.js';
import { cleanupNativeCorrections, SPACE_ID } from './native-work-correction.test-support.js';
import { calculatorRegression, nativeCheckpointHostFixture } from './native-work-checkpoints.host.test-support.js';

const hosts = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.close();
  await cleanupNativeCorrections();
  removeTestHosts();
});

it.each([
  ['absent', 'BOT_WORK_SCOPE_MISMATCH'],
  ['read', 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['auxiliary', 'BOT_WORK_SCOPE_MISMATCH'],
  ['work-space', 'BOT_WORK_SCOPE_MISMATCH'],
  ['source-directory', 'BOT_WORK_SPACE_SCOPE_MISMATCH'],
  ['project-source', 'BOT_WORK_SPACE_SCOPE_MISMATCH'],
  ['journey-source', 'agent_source_mismatch'],
  ['journey-path', 'BOT_WORK_SPACE_SCOPE_MISMATCH'],
  ['checkpoint-port', 'BOT_NATIVE_CHECKPOINT_UNAVAILABLE'],
  ['spaces-host', 'BOT_NATIVE_CHECKPOINT_UNAVAILABLE'],
  ['access', 'BOT_WORK_SPACE_UNAVAILABLE'],
  ['provider', 'BOT_WORK_SPACE_UNAVAILABLE'],
  ['stopped', 'BOT_WORK_SPACE_UNAVAILABLE'],
  ['verification', 'BOT_WORK_SPACE_UNVERIFIED'],
  ['remote', 'native_checkpoint_unavailable'],
])('refuses %s at the composed checkpoint boundary before snapshot effects', async (change, code) => {
  const f = await nativeCheckpointHostFixture();
  hosts.push(f.composition);
  const primary = f.primaryState();
  f.write('value.test.js', calculatorRegression);
  const inside = f.insideState();
  const workFile = path.join(f.dataDir, 'bots/work-sessions', `${digestMutationInput({ sessionId: f.sessionId })}.json`);
  const placementFile = path.join(f.dataDir, 'bots/work-space-placement',
    `${digestMutationInput({ rootSessionId: f.sessionId })}.json`);
  const placement = JSON.parse(fs.readFileSync(placementFile, 'utf8'));
  let sessionId = f.sessionId;
  switch (change) {
    case 'absent': sessionId = 'ses_absent'; break;
    case 'read': await f.editBot({ projects: { project: 'read' } }); break;
    case 'auxiliary':
      fs.writeFileSync(workFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(workFile, 'utf8')), role: 'auxiliary' }));
      break;
    case 'work-space': {
      const work = JSON.parse(fs.readFileSync(workFile, 'utf8'));
      fs.writeFileSync(workFile, JSON.stringify({ ...work, space: { ...work.space, spaceId: 'ff'.repeat(6) } }));
      break;
    }
    case 'source-directory':
      fs.writeFileSync(placementFile, JSON.stringify({ ...placement, sourceDirectory: path.join(f.host.root, 'other') }));
      break;
    case 'project-source':
      fs.writeFileSync(placementFile, JSON.stringify({ ...placement,
        source: { kind: 'project', directory: f.directory }, sourceDirectory: f.directory }));
      break;
    case 'journey-source': {
      const { record } = f.spaceRecords.read(SPACE_ID);
      // Reconstruct a stale mapping; ordinary record updates keep the source immutable.
      f.spaceRecords.remove(SPACE_ID);
      f.spaceRecords.write(SPACE_ID, { ...record, source: { ...placement.source, sessionId: 'ses_other' } });
      break;
    }
    case 'journey-path': f.spaceRecords.update(SPACE_ID, { spacePath: `${placement.capture.directory}-other` }); break;
    case 'checkpoint-port': delete f.spacesHost.journey.snapshotNativeCheckpoint; break;
    case 'spaces-host': f.checkpointState.available = false; break;
    case 'access': f.gatekeeper.readPolicy = async () => ({ grants: [] }); break;
    case 'provider':
      f.spaceRecords.update(SPACE_ID, { grants: [{ kind: 'login', id: 'fixture', provider: 'other', method: 'fixture' }] });
      break;
    case 'stopped': await f.place.stop(SPACE_ID); break;
    case 'verification': f.spacesHost.manager.verify = async () => [{ check: 'fixture-unverified' }]; break;
    case 'remote': Object.assign(f.place, { machine: 'controlled-other-machine' }); break;
    default: throw new Error(`Unknown checkpoint admission ${change}`);
  }
  const checkoutIndex = fs.readFileSync(f.host.sh(f.checkout.directory, ['rev-parse', '--git-path', 'index']).trim());

  await expect(f.composition.host.checkpointNativeWork(sessionId, 'regression')).rejects.toMatchObject({ code });

  expect(f.insideGit(['for-each-ref', '--format=%(refname)', 'refs/openchamber/result'])).toBe('');
  expect(f.host.sh(f.checkout.directory, ['for-each-ref', '--format=%(refname)',
    `refs/openchamber/spaces/${SPACE_ID}/result`, `refs/openchamber/spaces/${SPACE_ID}/checkpoints/`])).toBe('');
  expect(f.host.sh(f.checkout.directory, ['rev-parse', 'HEAD']).trim()).toBe(f.baseSha);
  expect(fs.readFileSync(f.host.sh(f.checkout.directory, ['rev-parse', '--git-path', 'index']).trim())).toEqual(checkoutIndex);
  expect(f.insideState()).toEqual(inside);
  expect(f.primaryState()).toEqual(primary);
  expect(f.checkpointState.proofs).toBe(0);
  expect(f.state.exports).toBe(0);
  if (change === 'checkpoint-port' || change === 'spaces-host') {
    expect(fs.existsSync(path.join(f.dataDir, 'bots/native-work-correction'))).toBe(false);
  }
});

it('keeps separated checkpoint authoring unavailable without constructing a local ledger', async () => {
  const f = await nativeCheckpointHostFixture();
  hosts.push(f.composition);
  const chats = createBotChatSessions({ dataDir: f.dataDir, separated: true, knowledge: null,
    getSpacesHost: () => f.spacesHost, readBot: async () => f.state.bot,
    listProjects: async () => [f.project], resolveProject: async () => f.project,
    clientFor: () => { throw new Error('Separated authoring cannot execute locally'); },
    assertStarted: () => {}, takeOverAvailable: false });

  await expect(chats.checkpointNativeWork(f.sessionId, 'regression'))
    .rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_UNAVAILABLE' });

  expect(f.checkpointState.snapshots).toBe(0);
  expect(fs.existsSync(path.join(f.dataDir, 'bots/native-work-correction'))).toBe(false);
});

it('retains an uncertain journey checkpoint across host reconstruction without another snapshot', async () => {
  const f = await nativeCheckpointHostFixture();
  hosts.push(f.composition);
  f.write('value.test.js', calculatorRegression);
  f.checkpointState.afterSnapshot = async () => { throw new Error('Controlled checkpoint reply lost'); };
  await expect(f.composition.host.checkpointNativeWork(f.sessionId, 'regression')).rejects.toThrow('Controlled checkpoint reply lost');
  const promoted = f.host.sh(f.checkout.directory, ['rev-parse', `refs/openchamber/spaces/${SPACE_ID}/result`]);
  await f.composition.host.stop();
  const fresh = f.composition.buildHost();
  try {
    await fresh.start();
    await expect(fresh.checkpointNativeWork(f.sessionId, 'regression'))
      .rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_EXPORT_UNSETTLED' });
    await expect(fresh.correctNativeWork(f.sessionId)).rejects.toMatchObject({ code: 'BOT_NATIVE_CHECKPOINT_INCOMPLETE' });
    expect(f.checkpointState.snapshots).toBe(1);
    expect(f.host.sh(f.checkout.directory, ['rev-parse', `refs/openchamber/spaces/${SPACE_ID}/result`])).toBe(promoted);
    expect(f.checkpointState.proofs).toBe(0);
    expect(f.state.exports).toBe(0);
  } finally { await fresh.stop(); }
});
