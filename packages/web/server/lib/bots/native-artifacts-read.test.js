import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import supertest from 'supertest';
import { afterEach, expect, it } from 'vitest';
import { createUiAuth } from '../ui-auth/ui-auth.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { withSourceControlFileLock } from '../source-control/file-lock.js';
import { artifactHash, artifactIdFor } from './artifacts-contract.js';
import { createBotArtifactCapture } from './artifacts-capture.js';
import { nativeArtifactReadSchema } from './native-artifacts-contract.js';
import { createNativeArtifactHost } from './native-artifacts-host.js';
import { createNativeArtifactOriginAuthority } from './native-artifacts-authority.js';
import { nativeArtifactHostFixture } from './native-artifacts-host.test-support.js';
import { registerNativeArtifactReadRoutes } from './native-artifacts-routes.js';
import { createBotWorkSessions } from './work-sessions.js';
import { mutationModule } from './native-work-correction.test-support.js';

const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const urlFor = (root, id) => `/api/bots/work/${root}/artifacts/${id}`;

async function fixture() {
  const f = await nativeArtifactHostFixture({ legacy: true });
  cleanups.push(() => f.close());
  const pending = f.start();
  await f.wait(pending);
  await f.host.nativeArtifacts.flush();
  const id = artifactIdFor(f.fixture.origin);
  const retained = await f.host.nativeArtifacts.read(f.rootSessionId, id);
  await f.answer();
  expect(await pending).toMatchObject({ ok: true });
  const auth = createUiAuth({ password: 'disposable-host-reader', readSettingsFromDiskMigrated: async () => ({}) });
  cleanups.push(() => auth.dispose());
  const mount = async (register = (app) => f.host.registerRoutes(app)) => {
    const app = express();
    app.post('/auth/session', express.json(), auth.handleSessionCreate);
    app.use('/api', auth.requireAuth);
    register(app);
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    });
    const request = supertest(server);
    const login = await request.post('/auth/session').send({ password: 'disposable-host-reader' }).expect(200);
    const reader = { get: (url) => request.get(url).set('Cookie', login.headers['set-cookie']) };
    return { reader, anonymous: request };
  };
  const editBot = async (change) => {
    const config = await f.fixture.config.readDefinitions(['project']);
    await f.fixture.config.saveDefinitions(config.definitions.map(change), config.revision);
  };
  const restored = (factory = createNativeArtifactHost, work = f.fixture.work) => factory({
    dataDir: f.fixture.dataDir, work, getSpacesHost: () => null, assertStarted() {},
    authorityFor: (sessionId) => createNativeArtifactOriginAuthority({
      dataDir: f.fixture.dataDir, sessionId, work, placement: f.fixture.placement, readBot: f.fixture.readBot,
    }),
  });
  return { ...f, id, retained, url: urlFor(f.rootSessionId, id), mount, editBot, restored };
}

it('recovers the exact attached page at read access after restart and source removal, preserving the legacy read', async () => {
  const f = await fixture();
  const capture = createBotArtifactCapture({ dataDir: path.join(f.fixture.root, 'legacy-execution'),
    resolveSession: f.host.artifacts.bindings.resolve, onCaptured: async () => {},
    publish: (manifest, bytes) => f.host.artifacts.artifacts.publish(manifest.binding, manifest, bytes) });
  const legacy = await capture.capture({ body: { format: 'html', content: '<p>Legacy result</p>' }, title: 'Earlier result' },
    { sessionId: f.legacySession, callId: 'call_legacy_read', directory: f.fixture.project.path });
  const legacyUrl = `/api/projects/project/bots/items/${f.legacyScope.itemId}/artifacts/${legacy.id}`;
  const first = await f.mount();
  const before = await first.reader.get(legacyUrl).expect(200);
  await f.editBot((bot) => ({ ...bot, projects: { project: 'read' }, artifacts: [] }));
  await f.restart();
  f.fixture.sessions.clear();
  f.fixture.messages.clear();
  f.fixture.spaces.splice(0);
  await fs.rm(path.join(f.fixture.root, 'child'), { recursive: true, force: true });
  await fs.rm(path.join(f.fixture.root, 'owned-checkout'), { recursive: true, force: true });
  const reads = [...f.fixture.sdkReads];
  const pulls = [...f.peer.requests];
  f.fixture.host.dispatcher.requestInside = async () => { throw new Error('The Space is gone'); };
  const { reader, anonymous } = await f.mount();

  await anonymous.get(f.url).expect(401);
  const response = await reader.get(f.url).expect(200);

  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.headers['x-content-type-options']).toBe('nosniff');
  expect(response.headers['content-type']).toMatch(/^application\/json/);
  expect(response.body).toEqual({ artifact: f.retained.manifest.metadata, payload: f.retained.payload });
  expect(nativeArtifactReadSchema.parse(response.body).payload.body.content).toBe(f.content);
  expect(Buffer.from(JSON.stringify(response.body.payload))).toEqual(f.retained.bytes);
  expect((await reader.get(legacyUrl).expect(200)).body).toEqual(before.body);
  expect(f.fixture.sdkReads).toEqual(reads);
  expect(f.peer.requests).toEqual(pulls);
  await expect(f.fixture.work.withCorrectionAdmission(f.rootSessionId, async () => {}))
    .rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  await expect(f.fixture.authority.admit(f.fixture.origin)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  await expect(f.fixture.authority.readOrigins('abcdef123456')).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
});

it.each([
  ['unknown root', 403, 'BOT_WORK_SCOPE_MISMATCH'],
  ['unknown artifact', 404, 'BOT_ARTIFACT_NOT_FOUND'],
  ['revoked grant', 403, 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['disabled Bot', 403, 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['auxiliary', 403, 'BOT_WORK_SCOPE_MISMATCH'],
  ['project removed', 500, 'BOT_ARTIFACT_READ_FAILED'],
  ['project moved', 403, 'BOT_WORK_SCOPE_MISMATCH'],
  ['work association', 409, 'BOT_NATIVE_ARTIFACT_SCOPE_CHANGED'],
  ['Space association', 403, 'BOT_WORK_SCOPE_MISMATCH'],
  ['placement association', 409, 'BOT_NATIVE_ARTIFACT_SCOPE_CHANGED'],
  ['retained association', 403, 'BOT_ARTIFACT_BINDING_MISMATCH'],
  ['unattached capture', 404, 'BOT_ARTIFACT_NOT_FOUND'],
])('refuses %s without a source read or collection', async (condition, status, code) => {
  const f = await fixture();
  let url = f.url;
  switch (condition) {
    case 'unknown root': url = urlFor('ses_unknown', f.id); break;
    case 'unknown artifact': url = urlFor(f.rootSessionId, artifactIdFor({ sessionId: f.rootSessionId, callId: 'missing' })); break;
    case 'revoked grant': await f.editBot((bot) => ({ ...bot, projects: {} })); break;
    case 'disabled Bot': await f.editBot((bot) => ({ ...bot, enabled: false })); break;
    case 'auxiliary': url = urlFor(await f.fixture.auxiliary(), f.id); break;
    case 'project removed': f.fixture.projects.splice(0); break;
    case 'project moved': f.fixture.project.path = path.join(f.fixture.root, 'moved'); break;
    case 'work association':
    case 'Space association': {
      const file = path.join(f.fixture.dataDir, 'bots/work-sessions',
        `${digestMutationInput({ sessionId: f.rootSessionId })}.json`);
      const work = await f.fixture.work.read(f.rootSessionId);
      await fs.writeFile(file, JSON.stringify(condition === 'work association'
        ? { ...work, parentSessionId: 'another_main' } : { ...work, space: { ...work.space, spaceId: 'fedcba654321' } }));
      break;
    }
    case 'placement association': {
      const file = path.join(f.fixture.dataDir, 'bots/work-space-placement',
        `${digestMutationInput({ rootSessionId: f.rootSessionId })}.json`);
      const placement = JSON.parse(await fs.readFile(file, 'utf8'));
      await fs.writeFile(file, JSON.stringify({ ...placement, sourceDirectory: path.join(f.fixture.root, 'different-checkout') }));
      break;
    }
    case 'retained association': {
      const binding = { ...f.retained.manifest.binding, directory: '/spaces/abcdef123456/other' };
      const { kind, title, interaction, requirement } = f.retained.manifest.metadata;
      const manifest = { ...f.retained.manifest, binding,
        inputDigest: artifactHash(JSON.stringify({ binding, body: f.retained.payload.body, kind, title, interaction, requirement })) };
      const file = path.join(f.fixture.dataDir, 'bots/artifacts/catalogs',
        `${artifactHash(JSON.stringify(['native-work', 'project', 'calculator', f.rootSessionId]))}.json`);
      await fs.writeFile(file, JSON.stringify({ version: 1, entries: [manifest] }));
      break;
    }
    case 'unattached capture': {
      const scope = ['native-work', 'project', 'calculator', f.rootSessionId];
      const file = path.join(f.fixture.dataDir, 'bots/artifacts/catalogs', `${digestMutationInput(scope)}.json`);
      // Keep the captured child and immutable owner blob, but remove the attachment catalog.
      await fs.rm(file);
      break;
    }
    default: throw new Error('Unknown read refusal');
  }
  const pulls = [...f.peer.requests];
  const sdk = [...f.fixture.sdkReads];
  const { reader } = await f.mount((app) => registerNativeArtifactReadRoutes(app, f.restored()));

  const response = await reader.get(url).expect(status);

  expect(response.body).toEqual({ code });
  expect(f.peer.requests).toEqual(pulls);
  expect(f.fixture.sdkReads).toEqual(sdk);
});

it('rejects malformed selectors and queries and explicitly refuses unsupported placement', async () => {
  const f = await fixture();
  const { reader } = await f.mount();
  for (const url of [urlFor(f.rootSessionId, 'invalid'), `${f.url}?directory=/spaces/abcdef123456/workspace`, `${f.url}?correction=true`]) {
    await reader.get(url).expect(400);
  }
  const unsupported = await f.mount((app) => registerNativeArtifactReadRoutes(app, null));
  expect((await unsupported.reader.get(f.url).expect(501)).body).toEqual({ code: 'BOT_NATIVE_ARTIFACT_READ_UNAVAILABLE' });
  const splitWork = createBotWorkSessions({ ...f.fixture.workOptions, separated: true });
  const split = await f.mount((app) => registerNativeArtifactReadRoutes(app, f.restored(createNativeArtifactHost, splitWork)));
  expect((await split.reader.get(f.url).expect(403)).body).toEqual({ code: 'BOT_NATIVE_CORRECTION_UNAVAILABLE' });
});

it('holds the existing work owner lock through the retained read callback', async () => {
  const f = await fixture();
  const lock = path.join(f.fixture.dataDir, 'bots/work-sessions',
    `${digestMutationInput({ sessionId: f.rootSessionId })}.json.owner.lock`);
  await f.fixture.work.withArtifactReadAdmission(f.rootSessionId, async () => {
    await expect(withSourceControlFileLock(lock, async () => {}, { waitMs: 0 }))
      .rejects.toMatchObject({ code: 'SOURCE_CONTROL_LOCK_BUSY' });
  });
});

it('the read-tier recovery fails with correction-only admission in a disposable host copy', async () => {
  const f = await fixture();
  await f.editBot((bot) => ({ ...bot, projects: { project: 'read' } }));
  const changed = await mutationModule(f.fixture.root, { module: './native-artifacts-host.ts',
    name: 'correction-only read', from: '.readAdmission', to: '.admission' });
  const mutant = await f.mount((app) => registerNativeArtifactReadRoutes(app, f.restored(changed.createNativeArtifactHost)));

  expect((await mutant.reader.get(f.url).expect(403)).body).toEqual({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  const restored = await f.mount((app) => registerNativeArtifactReadRoutes(app, f.restored()));
  expect((await restored.reader.get(f.url).expect(200)).body.payload).toEqual(f.retained.payload);
});
