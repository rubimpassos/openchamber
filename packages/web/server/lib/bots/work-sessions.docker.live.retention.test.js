import fs from 'node:fs/promises';
import http from 'node:http';
import express from 'express';
import supertest from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSpaceArchive } from '../spaces/space-archive.js';
import { createUiAuth } from '../ui-auth/ui-auth.js';
import { registerNativeArtifactReadRoutes } from './native-artifacts-routes.js';
import { proveLiveCalculatorArtifact } from './work-sessions.docker.live.artifact.test-support.js';
import { createLiveWorkFixture } from './work-sessions.docker.live.test-support.js';

const ENABLED = process.env.OPENCHAMBER_TEST_DOCKER_BOT_WORK === '1';
const TIMEOUT = 25 * 60_000;
const PASSWORD = 'disposable-retained-artifact-reader';

describe.skipIf(!ENABLED)('native Bot work: retain artifacts and transcript after Space removal', () => {
  const cleanups = [];
  const imported = new Map();
  let root;
  let archive;
  let fixture;
  let main;
  let work;
  const call = (action, input) => fixture.service.execute(action, input, main.directory,
    { contextSessionId: main.sessionId, callerSessionId: main.sessionId });
  const receipt = async (name, value) => fs.writeFile(`${root}/${name}.json`, JSON.stringify(value, null, 2));

  beforeAll(async () => {
    root = await fs.mkdtemp('/tmp/opencode/bot-native-retained-live-');
    process.stderr.write(`[bot work retention live] evidence: ${root}\n`);
    archive = createSpaceArchive({ dataDir: root, hostOpenCode: {
      importChat: async (chat) => { imported.set(chat.info.id, chat); },
      removeChat: async (sessionId) => { imported.delete(sessionId); },
    } });
    fixture = await createLiveWorkFixture(root, cleanups, archive);
    ({ session: main } = await fixture.chats.ensureMain('fixture-bot'));
    work = await call('session.create', {
      projectId: 'fixture-project', title: 'Retained native work', prompt: 'LIVE_BOT_FIRST_INFERENCE',
    });
    await receipt('work', work);
    await expect.poll(async () => (await fixture.seen()).some((entry) =>
      JSON.stringify(entry.messages).includes('LIVE_BOT_FIRST_INFERENCE')), { timeout: 120_000, interval: 1_000 }).toBe(true);
    await expect.poll(async () => (await call('session.messages', { sessionId: work.sessionId })).messages
      .filter((message) => message.role === 'assistant').map((message) => message.text),
    { timeout: 30_000 }).toEqual(['LIVE_BOT_INFERENCE_OK']);
  }, TIMEOUT);

  afterAll(async () => {
    const failures = [];
    for (const close of cleanups.reverse()) {
      try { await close(); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, 'Disposable retained-artifact fixture cleanup failed');
  }, 120_000);

  it('serves the exact retained artifact and archived transcript after removing the real Space', async () => {
    const artifact = await proveLiveCalculatorArtifact({ fixture, work, call, receipt, root });
    await expect.poll(async () => {
      const page = await fixture.inside(`/api/session/${work.sessionId}/message`);
      return page.data.find((message) => message.id === artifact.sourceMessageId)?.time?.completed;
    }, { timeout: 60_000, interval: 500 }).toEqual(expect.any(Number));
    await fixture.removeProvider();
    const removal = await fixture.spaces.journey.removeSpace(fixture.spaceId);
    await receipt('space-removal', removal);
    expect(removal).toMatchObject({ id: fixture.spaceId, removed: true,
      refsRemoved: true, failures: [], chats: { saved: expect.any(Number), failed: 0, listed: true } });

    const archived = imported.get(work.sessionId);
    expect(archived).toBeDefined();
    const archiveDirectory = archive.directoryOf(fixture.spaceId);
    expect(archived.info.location.directory).toBe(archiveDirectory);

    const auth = createUiAuth({ password: PASSWORD, readSettingsFromDiskMigrated: async () => ({}) });
    cleanups.push(() => auth.dispose());
    const app = express();
    app.use(express.json());
    app.post('/auth/session', auth.handleSessionCreate);
    app.use('/api', auth.requireAuth);
    app.use(archive.guard);
    app.get('/api/session/:id', (request, response) => {
      const chat = imported.get(request.params.id);
      if (!chat || request.get('x-opencode-directory') !== encodeURIComponent(archiveDirectory)) {
        return response.status(404).json({ code: 'native_not_found' });
      }
      return response.json({ data: chat.info });
    });
    app.get('/api/session/:id/message', (request, response) => {
      const chat = imported.get(request.params.id);
      if (!chat || request.get('x-opencode-directory') !== encodeURIComponent(archiveDirectory)) {
        return response.status(404).json({ code: 'native_not_found' });
      }
      return response.json({ data: chat.messages, cursor: {} });
    });
    registerNativeArtifactReadRoutes(app, fixture.botsHost.nativeArtifacts);
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(async () => {
      server.closeAllConnections();
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    });
    const request = supertest(server);
    const login = await request.post('/auth/session').send({ password: PASSWORD }).expect(200);
    const headers = { Cookie: login.headers['set-cookie'],
      'x-opencode-directory': encodeURIComponent(archiveDirectory) };

    const artifactUrl = `/api/bots/work/${work.sessionId}/artifacts/${artifact.artifactId}`;
    const anonymous = await request.get(artifactUrl);
    expect(anonymous.status).toBe(401);
    expect(anonymous.body).not.toHaveProperty('payload');
    const session = await request.get(`/api/session/${work.sessionId}`).set(headers).expect(200);
    expect(session.body.data).toMatchObject({
      id: work.sessionId, location: { directory: archiveDirectory }, time: { archived: expect.any(Number) },
    });
    const transcript = await request.get(`/api/session/${work.sessionId}/message`).set(headers).expect(200);
    const archivedSource = transcript.body.data.find((message) => message.id === artifact.sourceMessageId);
    expect(archivedSource).toMatchObject({ id: artifact.sourceMessageId, type: 'assistant',
      time: { completed: expect.any(Number) } });
    const refusal = await request.post(`/api/session/${work.sessionId}/prompt`).set(headers).send({ text: 'run a command' });
    expect(refusal.status).toBe(409);
    expect(refusal.body.code).toBe('archived_chat_read_only');

    const response = await request.get(artifactUrl).set('Cookie', login.headers['set-cookie']).expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toEqual({ artifact: artifact.retained.manifest.metadata, payload: artifact.retained.payload });
    expect(Buffer.from(JSON.stringify(response.body.payload))).toEqual(artifact.retained.bytes);
    await receipt('post-removal-archive-and-artifact', {
      archivedSession: session.body.data, transcript: transcript.body.data,
      artifact: response.body.artifact, payload: response.body.payload,
    });
    expect(fixture.failures).toEqual([]);
  }, TIMEOUT);
});
