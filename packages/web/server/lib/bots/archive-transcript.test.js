import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, it, expect } from 'vitest';
import { createHostFixture } from './host.test-support.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { createSpaceArchive } from '../spaces/space-archive.js';
import { createAgentUpstream } from '../agent-server/agent-upstream.js';
import { createFrontDoor, frontDoorRequestGate } from '../agent-server/front-door.js';

const SPACE = 'abcdef123456';
const SESSION = 'ses_retainednative';
const MESSAGE = { id: 'msg_retained', type: 'user', text: 'Retained calculator transcript' };
const cleanup = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function fixture(split, { retainedSpaceClaim = false } = {}) {
  let archive = null;
  const f = await createHostFixture({ getSpaceArchive: () => archive });
  cleanup.push(() => f.close());
  const bindings = path.join(f.dataDir, 'bots/work-sessions');
  await fs.mkdir(bindings, { recursive: true });
  for (const [sessionId, spaceId] of [[SESSION, SPACE], ['ses_missingarchive', SPACE], ['ses_wrongspace', '123456abcdef']]) {
    await fs.writeFile(path.join(bindings, `${digestMutationInput({ sessionId })}.json`), JSON.stringify({
      sessionId, directory: `/spaces/${spaceId}/workspace`, botId: 'removed-bot', projectId: 'project',
      mainSessionId: 'ses_removed_main', parentSessionId: 'ses_removed_main', role: 'work',
      space: { spaceId, rootSessionId: sessionId, hostDirectory: f.project.path },
    }));
  }
  const imported = new Map();
  const hostOpenCode = {
    importChat: async (chat) => { imported.set(chat.info.id, chat); },
    removeChat: async (id) => { imported.delete(id); },
  };
  archive = createSpaceArchive({ dataDir: f.dataDir, hostOpenCode });
  await archive.saveChats({
    spaceId: SPACE, name: 'Removed Space', projectDirectory: f.project.path, allowUnsaved: false,
    source: {
      listChats: async () => ({ complete: true, chats: [{ id: SESSION }, { id: 'ses_wrongspace' }] }),
      exportChat: async (id) => ({
        info: { id, projectID: 'project', cost: 0, time: { created: 1, updated: 2 },
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
        messages: [MESSAGE],
      }),
    },
  });
  // Reopen the persisted archive owner, as after a host restart.
  archive = createSpaceArchive({ dataDir: f.dataDir, hostOpenCode });
  const directory = archive.sessionDirectory(SPACE, SESSION);
  const native = express();
  native.post('/auth/session', (_req, res) => res.cookie('oc_ui_session', 'archive-test', { maxAge: 3_600_000 }).json({}));
  native.use((req, res) => {
    const match = /^\/api\/session\/([^/]+)(.*)$/.exec(req.path);
    const chat = imported.get(match?.[1]);
    if (!chat) return res.status(404).json({ code: 'native_not_found' });
    if (match[2] === '') return res.json({ data: chat.info });
    if (match[2] === '/message') return res.json({ data: chat.messages, cursor: {} });
    if (match[2] === `/message/${MESSAGE.id}`) return res.json({ data: chat.messages[0] });
    return res.status(404).json({ code: 'native_route_unknown' });
  });
  const app = express();
  if (split) app.use(frontDoorRequestGate);
  app.use(f.host.conversationGuard);
  app.use((req, res, next) => archive.guard(req, res, next));
  if (split) {
    const server = http.createServer(native);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanup.push(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
    const upstream = createAgentUpstream({ url: `http://127.0.0.1:${server.address().port}`, token: 'disposable-archive-test' });
    const door = createFrontDoor({ upstream,
      getSpacesHost: () => retainedSpaceClaim ? { index: { claimedBy: (id) => imported.has(id) ? SPACE : null } } : null, hub: {},
      uiAuthController: { enabled: false }, isRequestOriginAllowed: () => true });
    cleanup.push(() => door.close());
    app.use(door.middleware);
  }
  app.use('/api/spaces', (_req, res) => res.status(202).json({ code: 'active_space_route' }));
  app.use(native);
  return { app, directory, disconnectArchive: () => { archive = null; } };
}

it.each([false, true])('reads the exact persisted archived native transcript with split=%s', async (split) => {
  // Given a removed Bot definition and the actual Space archive import.
  const { app, directory } = await fixture(split);
  for (const suffix of ['', '/message', `/message/${MESSAGE.id}`]) {
    for (const method of ['get', 'head']) {
      // When the native client reads with no directory or the exact archived address.
      for (const headers of [{}, { 'x-opencode-directory': encodeURIComponent(directory) }]) {
        const response = await request(app)[method](`/api/session/${SESSION}${suffix}`).set(headers);
        // Then session detail and messages retain their native envelopes.
        expect(response.status, `${method} ${suffix}: ${JSON.stringify(response.body)}`).toBe(200);
        if (method === 'get') {
          if (suffix === '') expect(response.body.data).toMatchObject({ id: SESSION, location: { directory } });
          else expect(response.body.data).toEqual(suffix === '/message' ? [MESSAGE] : MESSAGE);
        }
      }
    }
  }
});

it.each([false, true])('keeps archived native scope and write refusals with split=%s', async (split) => {
  const { app, directory } = await fixture(split);
  const base = `/api/session/${SESSION}`;
  // Ordinary mismatches cannot substitute another archive address or broaden the native read paths.
  for (const route of [
    `${base}?directory=/other`,
    `${base}?location[directory]=/other`,
    `${base}?directory=${encodeURIComponent(directory)}&directory=/other`,
    '/api/session/ses_missingarchive',
    '/api/session/ses_wrongspace',
    `/api/spaces/123456abcdef/session/${SESSION}`,
    `${base}/message/${MESSAGE.id}/part`,
    `${base}/children`,
    `/api/experimental/session/${SESSION}/export`,
    `/api/openchamber/sessions/${SESSION}/metadata`,
    `/api/message-queue/sessions/${SESSION}`,
  ]) {
    const response = await request(app).get(route);
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('BOT_WORK_SCOPE_MISMATCH');
  }
  expect((await request(app).get(base).set('x-opencode-directory', '/other')).status).toBe(403);
  for (const [method, suffix] of [['post', '/prompt'], ['post', '/move'], ['patch', ''], ['delete', '']]) {
    const response = await request(app)[method](base + suffix).send({ directory });
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('BOT_WORK_SCOPE_MISMATCH');
  }
  const active = await request(app).get(`/api/spaces/${SPACE}/session/${SESSION}`);
  expect(active.status).toBe(split ? 404 : 202);
  expect(active.body.code).toBe(split ? 'space_not_found' : 'active_space_route');
  const childWrite = await request(app).post(`/api/spaces/${SPACE}/session/${SESSION}/prompt`);
  expect(childWrite.status).toBe(503);
  expect(childWrite.body.code).toBe('BOT_HOST_NOT_READY');
});

it('requires an active archive owner for the read exception', async () => {
  const { app, disconnectArchive } = await fixture(false);
  disconnectArchive();
  const response = await request(app).get(`/api/session/${SESSION}`);
  expect(response.status).toBe(403);
  expect(response.body.code).toBe('BOT_WORK_SCOPE_MISMATCH');
});

it('retains the split front door refusal while the session is still claimed by a Space', async () => {
  // Given archive succeeded but the Space claim remains, as when deletion failed.
  const { app, directory } = await fixture(true, { retainedSpaceClaim: true });
  for (const suffix of ['', '/message', `/message/${MESSAGE.id}`]) {
    for (const method of ['get', 'head']) {
      // When the client reads the exact imported archive address.
      const response = await request(app)[method](`/api/session/${SESSION}${suffix}`)
        .set('x-opencode-directory', encodeURIComponent(directory));
      // Then the existing split identity boundary still owns this refusal.
      expect(response.status).toBe(403);
      if (method === 'get') expect(response.body.code).toBe('agent_session_refused');
    }
  }
});
