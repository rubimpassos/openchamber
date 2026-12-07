import { expect, it } from 'vitest';
import { fixture } from './split-main-http.test-support.js';
import { createFrontDoor } from '../agent-server/front-door.js';
import { AgentUpstreamError, readBoundedBody } from '../agent-server/agent-upstream.js';
import express from 'express';
import { gzipSync } from 'node:zlib';

const archive = (f, ids, options = {}) => f.request('/api/openchamber/sessions/archive', {
  body: { ids, archivedAt: 1700 }, ...options,
});
const restore = (f, ids, options = {}) => f.request('/api/openchamber/sessions/unarchive', {
  body: { ids }, ...options,
});
const ordinary = (f, id) => f.sessions.set(id, { id, location: { directory: f.project.path } });
const gate = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

it('archives and restores the exact current main and transcript without requiring active inference admission', async () => {
  const f = await fixture({ mainArchives: true });
  const text = { id: 'msg_retained0001', text: 'Retain this conversation.' };
  await f.request(`/api/session/${f.main.sessionId}/prompt`, { body: text });
  const before = structuredClone(f.sessions.get(f.main.sessionId));
  f.controls.knowledge = false;

  const archived = await archive(f, [f.main.sessionId]);
  expect(await archived.json()).toEqual({ archived: [{ id: f.main.sessionId, archivedAt: 1700 }], failedIds: [] });
  await expect(f.host.splitMain.admitMainSession(f.main.sessionId)).rejects.toMatchObject({ code: 'BOT_MAIN_SESSION_ARCHIVED' });
  const restored = await restore(f, [f.main.sessionId]);

  expect(await restored.json()).toEqual({ restored: [{ id: f.main.sessionId, archivedAt: null }], failedIds: [] });
  expect(await f.host.splitMain.read(f.bot.id)).toEqual(f.main);
  expect(f.sessions.get(f.main.sessionId)).toEqual({ ...before, time: { ...before.time, archived: null } });
  expect(f.turns.get(f.main.sessionId)).toEqual([text]);
  expect(f.created.map(({ id }) => id)).toEqual([f.main.sessionId]);
  f.controls.knowledge = true;
  expect(await f.host.splitMain.admitMainSession(f.main.sessionId)).toEqual(f.main);
});

it.each(['disabled', 'revoked', 'unregistered', 'wrong address', 'read failed', 'changed grant', 'wrong directory']
  .flatMap((condition) => ['archive', 'restore'].map((action) => [condition, action])))(
  'keeps the ordinary companion when %s refuses main %s', async (condition, action) => {
    const f = await fixture({ mainArchives: true });
    ordinary(f, 'ses_before');
    ordinary(f, 'ses_after');
    if (action === 'restore') f.sessions.get(f.main.sessionId).time = { archived: 1700 };
    let directory = f.main.directory;
    switch (condition) {
      case 'disabled': await f.updateBot((bot) => ({ ...bot, enabled: false })); break;
      case 'revoked': await f.updateBot((bot) => ({ ...bot, projects: {} })); break;
      case 'unregistered': f.h.state.projects = []; break;
      case 'wrong address': f.sessions.get(f.main.sessionId).location.directory = '/other'; break;
      case 'read failed': f.controls.readStatus = 503; break;
      case 'changed grant':
        f.controls.afterExecution = async (operation) => {
          if (operation === 'main-read') await f.updateBot((bot) => ({ ...bot, projects: {} }));
        };
        break;
      case 'wrong directory': directory = f.project.path; break;
      default: throw new Error(`Unexpected condition ${condition}`);
    }

    const response = await (action === 'archive' ? archive : restore)(
      f, ['ses_before', f.main.sessionId, 'ses_after'], { directory });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(action === 'archive'
      ? { archived: [{ id: 'ses_before', archivedAt: 1700 }, { id: 'ses_after', archivedAt: 1700 }], failedIds: [f.main.sessionId] }
      : { restored: [{ id: 'ses_before', archivedAt: null }, { id: 'ses_after', archivedAt: null }], failedIds: [f.main.sessionId] });
    expect(f.archiveWrites.map(({ sessionId }) => sessionId).sort()).toEqual(['ses_after', 'ses_before']);
    expect(await f.host.splitMain.read(f.bot.id)).toEqual(f.main);
  },
);

it('keeps ordinary-only batching, duplicate order and individual native failures', async () => {
  const f = await fixture({ mainArchives: true });
  ordinary(f, 'ses_a');
  ordinary(f, 'ses_b');
  f.archiveControl.failIds.add('ses_b');

  const response = await archive(f, ['ses_a', 'ses_b', 'ses_a'], { directory: f.project.path });

  expect(await response.json()).toEqual({
    archived: [{ id: 'ses_a', archivedAt: 1700 }, { id: 'ses_a', archivedAt: 1700 }], failedIds: ['ses_b'],
  });
  expect(f.sessions.get(f.main.sessionId).time?.archived).toBeUndefined();
});

it('keeps mixed successful target order including repeated current mains and ordinary IDs', async () => {
  const f = await fixture({ mainArchives: true });
  ordinary(f, 'ses_a');
  ordinary(f, 'ses_b');
  const ids = ['ses_a', f.main.sessionId, 'ses_a', 'ses_b', f.main.sessionId];

  const response = await archive(f, ids);

  expect(await response.json()).toEqual({ archived: ids.map((id) => ({ id, archivedAt: 1700 })), failedIds: [] });
});

it.each(['ordinary', 'mixed'])('archives a compressed %s batch through the parsed Agent owner', async (kind) => {
  const f = await fixture({ mainArchives: true });
  ordinary(f, 'ses_ordinary');
  const ids = kind === 'mixed' ? ['ses_ordinary', f.main.sessionId] : ['ses_ordinary'];
  const response = await fetch(`${f.origin}/api/openchamber/sessions/archive`, {
    method: 'POST', headers: { cookie: f.cookie, 'content-type': 'application/json', 'content-encoding': 'gzip' },
    body: gzipSync(JSON.stringify({ ids, archivedAt: 1700 })),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ archived: ids.map((id) => ({ id, archivedAt: 1700 })), failedIds: [] });
});

it.each(['ordinary', 'mixed'].flatMap((kind) => ['archive', 'unarchive'].map((action) => [kind, action])))(
  'accepts a form %s batch for %s through the captured owner', async (kind, action) => {
    const f = await fixture({ mainArchives: true });
    ordinary(f, 'ses_ordinary');
    const ids = kind === 'mixed' ? ['ses_ordinary', f.main.sessionId, 'ses_ordinary'] : ['ses_ordinary'];
    if (action === 'unarchive') for (const id of ids) f.sessions.get(id).time = { archived: 1700 };
    const body = new URLSearchParams(ids.map((id) => ['ids[]', id])).toString();

    const response = await f.request(`/api/openchamber/sessions/${action}`, {
      body, headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      [action === 'archive' ? 'archived' : 'restored']: ids.map((id) => ({ id, archivedAt: action === 'archive' ? expect.any(Number) : null })), failedIds: [],
    });
    expect(f.archiveWrites.map(({ sessionId }) => sessionId).sort()).toEqual([...ids].sort());
    expect(await f.host.splitMain.read(f.bot.id)).toEqual(f.main);
  },
);

it('holds main archival through native acknowledgement while ensure waits and an ordinary companion completes', async () => {
  const f = await fixture({ mainArchives: true });
  ordinary(f, 'ses_companion');
  const entered = gate();
  const release = gate();
  const companion = gate();
  f.archiveControl.beforeWrite = async (id) => {
    if (id === f.main.sessionId) { entered.resolve(); await release.promise; }
    else companion.resolve();
  };
  const archiving = archive(f, [f.main.sessionId, 'ses_companion']);
  await entered.promise;
  const ensuring = f.host.splitMain.ensure(f.bot.id);
  try {
    await companion.promise;
    expect(f.created.map(({ id }) => id)).toEqual([f.main.sessionId]);
  } finally { release.resolve(); }

  expect((await archiving).status).toBe(200);
  const next = await ensuring;
  expect(next.sessionId).not.toBe(f.main.sessionId);
  expect(f.sessions.get(f.main.sessionId).time.archived).toBe(1700);
});

it('holds exact restoration through acknowledgement so a concurrent ensure retains the same mapping', async () => {
  const f = await fixture({ mainArchives: true });
  f.sessions.get(f.main.sessionId).time = { archived: 1700 };
  const entered = gate();
  const release = gate();
  f.archiveControl.beforeWrite = async () => { entered.resolve(); await release.promise; };
  const restoring = restore(f, [f.main.sessionId]);
  await entered.promise;
  const ensuring = f.host.splitMain.ensure(f.bot.id);
  release.resolve();

  expect((await restoring).status).toBe(200);
  expect(await ensuring).toEqual(f.main);
  expect(f.created.map(({ id }) => id)).toEqual([f.main.sessionId]);
});

it('fails a classified main replaced while waiting for its owner lock without ordinary redispatch', async () => {
  const classified = gate();
  const f = await fixture({ mainArchives: true, frontDoorFactory: (options) => createFrontDoor({
    ...options, mainSessionArchive: {
      ...options.mainSessionArchive,
      mainFor: async (id) => {
        const main = await options.mainSessionArchive.mainFor(id);
        classified.resolve();
        return main;
      },
    },
  }) });
  f.sessions.get(f.main.sessionId).time = { archived: 1700 };
  const entered = gate();
  const release = gate();
  f.controls.afterExecution = async (operation) => {
    if (operation === 'main-read') { entered.resolve(); await release.promise; }
  };
  const ensuring = f.host.splitMain.ensure(f.bot.id);
  await entered.promise;
  const archiving = archive(f, [f.main.sessionId]);
  try { await classified.promise; } finally { release.resolve(); }
  const next = await ensuring;

  expect(await (await archiving).json()).toEqual({ archived: [], failedIds: [f.main.sessionId] });
  expect(next.sessionId).not.toBe(f.main.sessionId);
  expect(f.archiveWrites).toEqual([]);
});

it('restores a replaced transcript without restoring the old current mapping', async () => {
  const f = await fixture({ mainArchives: true });
  await archive(f, [f.main.sessionId]);
  const next = await f.host.splitMain.ensure(f.bot.id);

  const response = await restore(f, [f.main.sessionId]);

  expect(await response.json()).toEqual({ restored: [{ id: f.main.sessionId, archivedAt: null }], failedIds: [] });
  expect(await f.host.splitMain.mainFor(f.main.sessionId)).toBe(null);
  await expect(f.host.splitMain.receiverFor(f.main.sessionId)).rejects.toMatchObject({ code: 'BOT_MAIN_CAPTURE_MISMATCH' });
  expect(await f.host.splitMain.read(f.bot.id)).toEqual(next);
  const read = await f.request(`/api/session/${f.main.sessionId}`, { method: 'GET' });
  expect(await read.json()).toMatchObject({ data: { id: f.main.sessionId, time: { archived: null } } });
});

it.each(['native', 'Agent'])('reports lost %s acknowledgements per ID and retries restoration without allocating history', async (peer) => {
  const f = await fixture({ mainArchives: true });
  const request = f.upstream.request;
  let dropped = false;
  if (peer === 'native') f.archiveControl.dropResponse = true;
  else f.upstream.request = async (input) => {
    const response = await request(input);
    if (!dropped && input.path === '/api/openchamber/sessions/archive') {
      dropped = true;
      await readBoundedBody(response, 1024 * 1024);
      throw new AgentUpstreamError('agent_unreachable');
    }
    return response;
  };
  const uncertain = await archive(f, [f.main.sessionId]);
  expect(await uncertain.json()).toEqual({ archived: [], failedIds: [f.main.sessionId] });
  expect(f.sessions.get(f.main.sessionId).time.archived).toBe(1700);
  f.archiveControl.dropResponse = false;

  const response = await restore(f, [f.main.sessionId]);

  expect(await response.json()).toEqual({ restored: [{ id: f.main.sessionId, archivedAt: null }], failedIds: [] });
  expect(await f.host.splitMain.read(f.bot.id)).toEqual(f.main);
  expect(f.created.map(({ id }) => id)).toEqual([f.main.sessionId]);
});

it.each(['body', 'query'])('rejects a conflicting main archive directory supplied in the %s', async (source) => {
  const f = await fixture({ mainArchives: true });
  const response = await f.request(`/api/openchamber/sessions/archive${source === 'query' ? '?location%5Bdirectory%5D=%2Fother' : ''}`, {
    body: { ids: [f.main.sessionId], archivedAt: 1700, ...(source === 'body' ? { directory: '/other' } : {}) },
  });
  expect(await response.json()).toEqual({ archived: [], failedIds: [f.main.sessionId] });
  expect(f.archiveWrites).toEqual([]);
});

it('leaves an explicitly Space-addressed archive body unread for its existing owner', async () => {
  const f = await fixture({ mainArchives: true, spaces: true, spaceOptions: {
    configureChild: (child) => child.post('/api/openchamber/sessions/archive', express.text({ type: 'application/json' }),
      (req, res) => res.json({ raw: req.body })),
  } });
  const body = '{ "ids": ["ses_space"], "archivedAt": 1700 }';
  const response = await f.request(`/api/spaces/${f.space.id}/openchamber/sessions/archive`, { body, directory: null });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ raw: body });
  expect(f.archiveWrites).toEqual([]);
});

it('rejects unauthorized and invalid batches before any archive mutation', async () => {
  const f = await fixture({ mainArchives: true });
  expect((await archive(f, [f.main.sessionId], { authenticated: false })).status).toBe(401);
  expect((await f.request('/api/openchamber/sessions/archive', { body: `ids[]=${f.main.sessionId}`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, authenticated: false })).status).toBe(401);
  expect((await f.request('/api/openchamber/sessions/archive', { body: `ids[]=${f.main.sessionId}&archivedAt=1700`, headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status).toBe(400);
  for (const ids of [[], [f.main.sessionId, null], Array(501).fill(f.main.sessionId)]) {
    expect((await archive(f, ids)).status).toBe(400);
  }
  expect(f.archiveWrites).toEqual([]);
});

it('retains the original Agent archive path when the owner archive port is unmounted', async () => {
  const f = await fixture({ mainArchives: true,
    frontDoorFactory: ({ mainSessionArchive: _owner, ...options }) => createFrontDoor(options) });
  ordinary(f, 'ses_ordinary');

  const response = await archive(f, ['ses_ordinary'], { directory: f.project.path });

  expect(await response.json()).toEqual({ archived: [{ id: 'ses_ordinary', archivedAt: 1700 }], failedIds: [] });
});
