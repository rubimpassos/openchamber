import { expect, it } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { artifactIdFor } from './artifacts-contract.js';
import { splitArtifactFixture } from './native-artifacts-split.test-support.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { cleanups } from '../agent-server/bot-service-main.test-support.js';
import { withSourceControlFileLock } from '../source-control/file-lock.js';
import { createNativeArtifactRead } from './native-artifacts.js';
import { mutationModule } from './native-work-correction.test-support.js';

const recordPath = (f, owner, key) => path.join(f.dataDir, 'bots', owner, `${digestMutationInput(key)}.json`);
const readUrl = (f) => `/api/bots/work/${f.root.sessionId}/artifacts/${artifactIdFor(f.origin)}`;

it.each(['pr', 'merge'])('captures and attaches exact split child bytes at %s without enabling local correction', async (access) => {
  const f = await splitArtifactFixture(access);
  const pending = f.startRender();
  await f.wait(pending);
  await f.host.nativeArtifacts.flush();

  const saved = await f.host.nativeArtifacts.read(f.root.sessionId, artifactIdFor(f.origin));

  expect(saved.bytes).toEqual(Buffer.from(JSON.stringify({
    version: 1, body: { format: 'html', content: f.content }, assets: [],
  })));
  expect(f.state.pulls.map(({ spaceId, path }) => [spaceId, path.split('/').at(-1)]))
    .toEqual([[f.space.id, 'pull'], [f.space.id, 'chunk']]);
  await expect(f.work.withCorrectionAdmission(f.root.sessionId, async () => {}))
    .rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_UNAVAILABLE' });
  await expect(f.host.correctNativeWork(f.root.sessionId)).rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_UNAVAILABLE' });
  await expect(f.host.proveNativeWork(f.root.sessionId)).rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_UNAVAILABLE' });
  await f.answer();
  expect(await pending).toMatchObject({ ok: true });
});

it('reads exact attached split bytes at read access after archival, restart and removal of all execution sources', async () => {
  const f = await splitArtifactFixture();
  const pending = f.startRender();
  await f.wait(pending);
  await f.host.nativeArtifacts.flush();
  const retained = await f.host.nativeArtifacts.read(f.root.sessionId, artifactIdFor(f.origin));
  await f.answer();
  expect(await pending).toMatchObject({ ok: true });
  f.state.sessions.get(f.root.sessionId).time.archived = 123;
  await f.updateBot((bot) => ({ ...bot, projects: { [f.project.id]: 'read' }, artifacts: [] }));
  await f.host.stop();
  f.state.sessions.clear();
  f.state.spaces.splice(0);
  f.sessions.clear();
  await f.child.stop();
  await fs.rm(f.checkout, { recursive: true });
  await fs.rm(path.join(f.directory, 'space-child'), { recursive: true });
  await fs.rm(path.join(f.dataDir, 'bots/main-sessions'), { recursive: true });
  const restored = f.h.buildHost();
  cleanups.push(() => restored.stop());
  await restored.start();
  const get = await f.mountRead(restored);
  const reads = [...f.state.sourceReads];
  const execution = [...f.requests];

  const response = await get(readUrl(f));

  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const body = await response.json();
  expect(body).toEqual({ artifact: retained.manifest.metadata, payload: retained.payload });
  expect(Buffer.from(JSON.stringify(body.payload))).toEqual(retained.bytes);
  expect(f.state.sourceReads).toEqual(reads);
  expect(f.requests).toEqual(execution);
  await expect(f.authorityFor().admit(f.origin)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  await expect(f.authorityFor().readOrigins(f.space.id)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
});

it.each([
  ['read', 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['revoked', 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['disabled', 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['unregistered', 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['moved', 'BOT_WORK_SCOPE_MISMATCH'],
  ['creator', 'BOT_WORK_SCOPE_MISMATCH'],
  ['unacknowledged main', 'BOT_WORK_SCOPE_MISMATCH'],
  ['main creation', 'BOT_WORK_SCOPE_MISMATCH'],
  ['archived main', 'BOT_MAIN_SESSION_ARCHIVED'],
  ['pending capture', 'BOT_WORK_SPACE_SCOPE_MISMATCH'],
])('refuses a new split artifact with %s admission before reading its source', async (condition, code) => {
  const f = await splitArtifactFixture();
  switch (condition) {
    case 'read': await f.updateBot((bot) => ({ ...bot, projects: { [f.project.id]: 'read' } })); break;
    case 'revoked': await f.updateBot((bot) => ({ ...bot, projects: {} })); break;
    case 'disabled': await f.updateBot((bot) => ({ ...bot, enabled: false })); break;
    case 'unregistered': f.projects.splice(0); break;
    case 'moved': f.project.path = path.join(f.directory, 'moved'); break;
    case 'creator': {
      const file = recordPath(f, 'work-sessions', { sessionId: f.root.sessionId });
      const work = JSON.parse(await fs.readFile(file, 'utf8'));
      await fs.writeFile(file, JSON.stringify({ ...work, parentSessionId: 'another-main' }));
      break;
    }
    case 'unacknowledged main': {
      const file = recordPath(f, 'main-sessions', { botId: f.bot.id });
      const record = JSON.parse(await fs.readFile(file, 'utf8'));
      await fs.writeFile(file, JSON.stringify({ version: 1, state: 'allocating', request: record.request }));
      break;
    }
    case 'main creation':
    case 'pending capture': {
      const file = recordPath(f, 'work-space-placement', { rootSessionId: f.root.sessionId });
      const placement = JSON.parse(await fs.readFile(file, 'utf8'));
      if (condition === 'main creation') placement.main.capture.session.createdAt += 1;
      else placement.state = 'pending';
      await fs.writeFile(file, JSON.stringify(placement));
      break;
    }
    case 'archived main': f.sessions.get(f.main.sessionId).time = { created: 17, updated: 18, archived: 19 }; break;
    default: throw new Error('Unknown split admission case');
  }
  const reads = [...f.state.sourceReads];

  await expect(f.authorityFor().admit(f.origin)).rejects.toMatchObject({ code });

  expect(f.state.sourceReads).toEqual(reads);
});

it('holds the same work owner through split read admission without opening the agent main', async () => {
  const f = await splitArtifactFixture();
  const lock = `${recordPath(f, 'work-sessions', { sessionId: f.root.sessionId })}.owner.lock`;
  f.controls.readStatus = 503;

  const current = await f.authorityFor().readAdmission.withCurrent(f.root.sessionId, async (current) => {
    await expect(withSourceControlFileLock(lock, async () => {}, { waitMs: 0 }))
      .rejects.toMatchObject({ code: 'SOURCE_CONTROL_LOCK_BUSY' });
    return current.binding;
  });

  expect(current).toMatchObject({ sessionId: f.root.sessionId, spaceId: f.space.id });
});

it('drains an admitted split capture after stop closes main execution and refuses new artifact work', async () => {
  const f = await splitArtifactFixture();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  cleanups.push(() => release.resolve());
  f.state.beforeRequest = async () => { entered.resolve(); await release.promise; };
  const pending = f.startRender();
  await f.wait(pending);
  await entered.promise;

  const stopped = f.host.stop();
  await expect(Promise.resolve().then(() => f.host.nativeArtifacts.collect({ sessionId: f.root.sessionId,
    spaceId: f.space.id, artifactId: artifactIdFor(f.origin) }))).rejects.toMatchObject({ code: 'BOT_HOST_NOT_READY' });
  release.resolve();
  await stopped;

  const retained = f.authorityFor();
  expect((await createNativeArtifactRead({ dataDir: f.dataDir, admission: retained.readAdmission })(
    f.root.sessionId, artifactIdFor(f.origin))).payload.body.content).toBe(f.content);
  expect(f.state.pulls.map(({ path }) => path.split('/').at(-1))).toEqual(['pull', 'chunk']);
  await f.answer();
  expect(await pending).toMatchObject({ ok: true });
});

it('recovers a lost split artifact wake after restart without rereading the producing message', async () => {
  const f = await splitArtifactFixture();
  f.state.events = false;
  const pending = f.startRender();
  await f.wait(pending);
  f.message.content = [];
  await expect(f.host.nativeArtifacts.read(f.root.sessionId, artifactIdFor(f.origin)))
    .rejects.toMatchObject({ code: 'BOT_ARTIFACT_NOT_FOUND' });
  await f.host.stop();
  const reads = f.state.sourceReads.filter((route) => route.includes('/message/'));
  const restored = f.h.buildHost();
  cleanups.push(() => restored.stop());

  await restored.start();
  await restored.nativeArtifacts.flush();

  expect((await restored.nativeArtifacts.read(f.root.sessionId, artifactIdFor(f.origin))).payload.body.content).toBe(f.content);
  expect(f.state.sourceReads.filter((route) => route.includes('/message/'))).toEqual(reads);
  expect(f.state.pulls.map(({ path }) => path.split('/').at(-1))).toEqual(['pull', 'chunk']);
  await f.answer();
  expect(await pending).toMatchObject({ ok: true });
});

it('the archived-main refusal discriminates when live admission is removed in a disposable authority copy', async () => {
  const f = await splitArtifactFixture();
  f.sessions.get(f.main.sessionId).time = { created: 17, updated: 18, archived: 19 };
  await expect(f.authorityFor().admit(f.origin)).rejects.toMatchObject({ code: 'BOT_MAIN_SESSION_ARCHIVED' });
  const changed = await mutationModule(f.directory, { module: './native-artifacts-authority.ts',
    name: 'captured main without live admission', from: 'await options.admitMainSession?.(work.mainSessionId)',
    to: 'placement.main.capture.session' });

  const admitted = await f.authorityFor(changed.createNativeArtifactOriginAuthority).admit(f.origin);

  expect(admitted.origin).toEqual(f.origin);
  await expect(f.authorityFor().admit(f.origin)).rejects.toMatchObject({ code: 'BOT_MAIN_SESSION_ARCHIVED' });
});
