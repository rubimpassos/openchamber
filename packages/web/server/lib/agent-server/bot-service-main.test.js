import path from 'node:path';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { expect, it } from 'vitest';
import { KNOWLEDGE_ENTRY_KEYS } from '../session-knowledge/runtime.js';
import { createUiAuth } from '../ui-auth/ui-auth.js';
import { frontDoorRequestGate } from './front-door.js';
import { BOT_SERVICE_ROUTE, botRequestAssociation } from './bot-service-contract.js';
import { cleanups, serve, fixture } from './bot-service-main.test-support.js';

it('creates one authenticated native main and reuses its captured identity after agent restart', async () => {
  const f = await fixture();
  const session = await f.main.ensure(f.bot.id);
  await f.restart();
  expect(await f.main.ensure(f.bot.id)).toEqual(session);
  expect(await f.main.read(f.bot.id)).toEqual({ session, archived: false });
  expect(await f.main.sync(f.bot.id)).toEqual(session);
  expect(f.created.map((entry) => entry.id)).toEqual([f.request.capture.session.sessionId]);
  expect(path.dirname(session.directory)).toBe(path.join(f.root, 'agent/bots/home'));
  expect(f.created[0]).toMatchObject({ model: { providerID: 'test', id: 'model', variant: 'small' }, agent: 'build',
    permissions: [{ action: '*', resource: '*', effect: 'deny' }, { action: 'question', resource: '*', effect: 'allow' },
      { action: 'openchamber', resource: '*', effect: 'allow' }, { action: 'openchamber_render', resource: '*', effect: 'allow' },
      { action: 'openchamber_bot', resource: '*', effect: 'allow' }],
    metadata: { openchamber: { lead: { at: 17 }, automation: { source: 'bot', role: 'main', botId: f.bot.id } } } });
  expect(f.instructions.has(KNOWLEDGE_ENTRY_KEYS.lead)).toBe(true);
});

it('keeps private main operations behind regular agent authentication and refuses front-door UI access', async () => {
  const f = await fixture();
  for (const operation of ['main-ensure', 'main-adopt']) {
    expect((await fetch(`${f.server.origin}${BOT_SERVICE_ROUTE}/${operation}`, { method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(f.request) })).status).toBe(401);
  }
  const ownerPassword = randomUUID();
  const ownerAuth = createUiAuth({ password: ownerPassword }); cleanups.push(() => ownerAuth.dispose());
  const door = express();
  door.post('/auth/session', express.json(), ownerAuth.handleSessionCreate);
  door.use('/api', ownerAuth.requireAuth); door.use(frontDoorRequestGate);
  const origin = (await serve(door)).origin;
  const login = await fetch(`${origin}/auth/session`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: ownerPassword }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  expect(await f.main.ensure(f.bot.id)).toMatchObject(f.request.capture.session);
  for (const operation of ['main-read', 'main-adopt']) {
    expect((await fetch(`${origin}${BOT_SERVICE_ROUTE}/${operation}`, { method: 'POST', headers: { cookie, accept: 'application/json' } })).status).toBe(403);
  }
});

it.each(['directory', 'metadata', 'permissions', 'command', 'itemId', 'session.directory'])('rejects caller-selected %s before execution', async (field) => {
  const f = await fixture();
  const capture = field === 'session.directory' ? { ...f.request.capture, session: { ...f.request.capture.session, directory: f.project.path } }
    : { ...f.request.capture, [field]: 'chosen' };
  const reply = await f.send('main-ensure', { ...f.request, capture });
  expect(reply.status).toBe(400);
  expect(f.created).toEqual([]);
});

it.each(['main-read', 'main-sync'])('refuses %s without an execution receipt', async (operation) => {
  const f = await fixture();
  expect(await f.send(operation)).toMatchObject({ status: 409, body: { code: 'BOT_MAIN_CAPTURE_MISMATCH' } });
  expect(f.created).toEqual([]);
});

it('retains an allocating capture after knowledge failure and retries the same native session', async () => {
  const f = await fixture(); f.controls.knowledge = false;
  await expect(f.main.ensure(f.bot.id)).rejects.toMatchObject({ code: 'BOT_MAIN_KNOWLEDGE_UNAVAILABLE' });
  await expect(f.main.read(f.bot.id)).rejects.toMatchObject({ code: 'BOT_MAIN_CAPTURE_MISMATCH' });
  f.controls.knowledge = true; await f.restart();
  expect(await f.main.ensure(f.bot.id)).toMatchObject(f.request.capture.session);
  expect(f.created).toHaveLength(1);
});

it('reconciles a lost native create response without another creation', async () => {
  const f = await fixture(); f.controls.dropCreate = true;
  await expect(f.main.ensure(f.bot.id)).rejects.toHaveProperty('code');
  f.controls.dropCreate = false; await f.restart();
  expect(await f.main.ensure(f.bot.id)).toMatchObject(f.request.capture.session);
  expect(f.created).toHaveLength(1);
});

it('retains allocation without creating when the native read is unavailable', async () => {
  const f = await fixture(); f.controls.readStatus = 503;
  await expect(f.main.ensure(f.bot.id)).rejects.toHaveProperty('code');
  expect(f.created).toEqual([]);
  f.controls.readStatus = null;
  expect(await f.main.ensure(f.bot.id)).toMatchObject(f.request.capture.session);
});

it('refuses a moved registered project without changing the native session', async () => {
  const f = await fixture(); await f.main.ensure(f.bot.id);
  f.project.path = path.join(f.root, 'moved'); await fs.mkdir(f.project.path);
  await expect(f.main.sync(f.bot.id)).rejects.toMatchObject({ code: 'BOT_MAIN_CAPTURE_MISMATCH' });
  expect(f.created).toHaveLength(1);
});

it.each(['missing capture', 'unregistered project', 'revoked access', 'offline'])('fails closed with %s', async (condition) => {
  const f = await fixture();
  if (condition === 'missing capture') f.controls.capture = null;
  if (condition === 'unregistered project') f.controls.registered = false;
  if (condition === 'revoked access') f.bot.projects = {};
  if (condition === 'offline') await f.server.close();
  await expect(f.main.ensure(f.bot.id)).rejects.toHaveProperty('code');
  expect(f.created).toEqual([]);
});

it.each(['botId', 'projectId', 'createdAt', 'selection'])('refuses a changed %s association for the recorded session', async (field) => {
  const f = await fixture(); await f.main.ensure(f.bot.id);
  const changed = structuredClone(f.request);
  if (field === 'botId') changed.capture.botId = 'other';
  if (field === 'projectId') changed.projectId = 'other';
  if (field === 'createdAt') changed.capture.session.createdAt += 1;
  if (field === 'selection') changed.capture.selection.modelID = 'other';
  expect((await f.send('main-ensure', changed)).status).toBe(field === 'projectId' ? 403 : 409);
  expect(f.created).toHaveLength(1);
});

it.each(['parent', 'directory', 'bot', 'lead'])('refuses a native session with mismatched %s', async (field) => {
  const f = await fixture(); const session = await f.main.ensure(f.bot.id);
  const info = f.sessions.get(session.sessionId);
  if (field === 'parent') info.parentID = 'ses_parent';
  if (field === 'directory') info.location.directory = f.project.path;
  if (field === 'bot') info.metadata.openchamber.automation.botId = 'other';
  if (field === 'lead') info.metadata.openchamber.lead.at += 1;
  await expect(f.main.sync(f.bot.id)).rejects.toMatchObject({ code: 'BOT_MAIN_SESSION_MISMATCH' });
  expect(f.created).toHaveLength(1);
});

it.each(['missing', 'archived', 'unavailable'])('does not replace a ready native session that becomes %s', async (condition) => {
  const f = await fixture(); const session = await f.main.ensure(f.bot.id);
  if (condition === 'missing') f.sessions.delete(session.sessionId);
  if (condition === 'archived') f.sessions.get(session.sessionId).time = { archived: 99 };
  if (condition === 'unavailable') f.controls.readStatus = 503;
  await expect(f.main.ensure(f.bot.id)).rejects.toHaveProperty('code');
  expect(f.created).toHaveLength(1);
});

it('rejects a bounded success reply naming another session even with the correct request association', async () => {
  const f = await fixture();
  f.controls.reply = async () => ({ ...f.request.capture.session, sessionId: 'ses_unrelated', directory: f.project.path });
  await expect(f.main.ensure(f.bot.id)).rejects.toMatchObject({ code: 'BOT_EXECUTION_UNRELATED_REPLY' });
  const request = f.request;
  f.upstream.request = async () => {
    const { Readable } = await import('node:stream');
    return Object.assign(Readable.from([JSON.stringify({ association: { ...botRequestAssociation('main-ensure', request), digest: '0'.repeat(64) },
      result: { ...request.capture.session, directory: f.project.path } })]), { statusCode: 200 });
  };
  await expect(f.main.ensure(f.bot.id)).rejects.toMatchObject({ code: 'BOT_EXECUTION_INVALID_RESPONSE' });
});
