import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createOwnerBotMainSessions } from './owner-main-sessions.js';
import { fixture as executionFixture } from '../agent-server/bot-service-main.test-support.js';
import { botBoundaryError } from '../agent-server/bot-service-contract.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { isString } from '../shared/guards.js';

const fixture = async () => {
  const f = await executionFixture();
  const dataDir = path.join(f.root, 'owner');
  const projects = [{ id: 'ungranted', path: f.project.path }, f.project];
  f.bot.projects = { removed: 'read', [f.project.id]: 'read' };
  const options = { dataDir, upstream: f.upstream,
    readBot: async (id) => id === f.bot.id ? f.bot : null,
    listProjects: async () => projects,
    select: async () => structuredClone(f.request.capture.selection),
    now: () => 100,
  };
  const directory = path.join(dataDir, 'bots/main-sessions');
  const file = path.join(directory, `${digestMutationInput({ botId: f.bot.id })}.json`);
  return { ...f, dataDir, directory, file, projects, owner: createOwnerBotMainSessions(options),
    reopen: () => createOwnerBotMainSessions(options) };
};

it('selects an accessible registered setup project and retains one current native main across owner restarts', async () => {
  const f = await fixture();
  const [first, repeated] = await Promise.all([f.owner.ensure(f.bot.id), f.reopen().ensure(f.bot.id)]);
  const reopened = f.reopen();

  expect(repeated).toEqual(first);
  expect(await reopened.ensure(f.bot.id)).toEqual(first);
  expect(await reopened.read(f.bot.id)).toEqual(first);
  expect(await reopened.botFor(first.sessionId)).toBe(f.bot.id);
  expect(f.requests.find((entry) => entry.operation === 'main-ensure').input.projectId).toBe(f.project.id);
  expect(f.created.map((entry) => entry.id)).toEqual([first.sessionId]);
  expect(f.created[0]).not.toHaveProperty('parentID');
  expect(f.created[0].metadata.openchamber.automation).toEqual({ source: 'bot', role: 'main', botId: f.bot.id, notify: 'attention' });
  expect(await fs.readdir(path.join(f.dataDir, 'bots'))).toEqual(['main-sessions']);
});

it('persists allocation before the agent call and retries the same capture after a failed call and owner restart', async () => {
  const f = await fixture();
  f.controls.reply = async () => { throw botBoundaryError('BOT_EXECUTION_FAILED', 503); };
  await expect(f.owner.ensure(f.bot.id)).rejects.toMatchObject({ code: 'BOT_EXECUTION_FAILED' });
  const first = f.requests[0].input;
  expect(await f.reopen().read(f.bot.id)).toBeNull();
  expect(await f.reopen().botFor(first.capture.session.sessionId)).toBeNull();
  expect(f.created).toEqual([]);

  f.bot.name = 'Renamed during retry'; f.request.capture.selection.modelID = 'changed';
  f.controls.reply = null;
  const recovered = await f.reopen().ensure(f.bot.id);
  expect(f.requests[1].input).toEqual({ ...first, purpose: { name: f.bot.name, mission: f.bot.mission } });
  expect(recovered.sessionId).toBe(first.capture.session.sessionId);
  expect(f.created).toHaveLength(1);
});

it('keeps an already created session private until the successful address is durably committed', async () => {
  const f = await fixture(); const entered = Promise.withResolvers(); const release = Promise.withResolvers();
  f.controls.afterExecution = async (_operation, input) => { entered.resolve(input); await release.promise; };
  const ensuring = f.owner.ensure(f.bot.id);
  try {
    const input = await entered.promise;
    expect(await f.reopen().read(f.bot.id)).toBeNull();
    expect(await f.reopen().botFor(input.capture.session.sessionId)).toBeNull();
  } finally { release.resolve(); }
  const session = await ensuring;
  expect(await f.reopen().read(f.bot.id)).toEqual(session);
  expect(await f.reopen().botFor(session.sessionId)).toBe(f.bot.id);
});

it('recovers a lost native creation response through the original owner allocation', async () => {
  const f = await fixture(); f.controls.dropCreate = true;
  await expect(f.owner.ensure(f.bot.id)).rejects.toHaveProperty('code');
  const createdId = f.created[0].id;
  expect(await f.reopen().botFor(createdId)).toBeNull();
  f.controls.dropCreate = false;

  const session = await f.reopen().ensure(f.bot.id);
  expect(session.sessionId).toBe(createdId);
  expect(f.created).toHaveLength(1);
  expect(await f.reopen().read(f.bot.id)).toEqual(session);
});

it('replaces only a proven archived current main, with a fresh identity even when the clock has not advanced', async () => {
  const f = await fixture(); const first = await f.owner.ensure(f.bot.id);
  f.sessions.get(first.sessionId).time = { archived: 101 };
  f.request.capture.selection.modelID = 'new-model';

  const next = await f.reopen().ensure(f.bot.id);
  expect(next.sessionId).not.toBe(first.sessionId);
  expect(next.createdAt).toBe(first.createdAt + 1);
  expect(await f.owner.botFor(first.sessionId)).toBeNull();
  expect(await f.owner.botFor(next.sessionId)).toBe(f.bot.id);
  expect(await f.owner.read(f.bot.id)).toEqual(next);
  expect(f.created.map((entry) => entry.id)).toEqual([first.sessionId, next.sessionId]);
  expect(f.created[1].model.id).toBe('new-model');
});

it.each(['agent offline', 'native unavailable', 'native missing'])('preserves the ready mapping when %s prevents an authoritative archive probe', async (condition) => {
  const f = await fixture(); const first = await f.owner.ensure(f.bot.id);
  const saved = await fs.readFile(f.file, 'utf8');
  if (condition === 'agent offline') await f.server.close();
  if (condition === 'native unavailable') f.controls.readStatus = 503;
  if (condition === 'native missing') f.sessions.delete(first.sessionId);

  await expect(f.reopen().ensure(f.bot.id)).rejects.toHaveProperty('code');
  expect(await fs.readFile(f.file, 'utf8')).toBe(saved);
  expect(await f.reopen().read(f.bot.id)).toEqual(first);
  expect(await f.reopen().botFor(first.sessionId)).toBe(f.bot.id);
  expect(f.created).toHaveLength(1);
});

it.each(['main-read', 'main-sync'])('refuses a substituted directory in %s without rewriting the owner mapping', async (operation) => {
  const f = await fixture(); const first = await f.owner.ensure(f.bot.id);
  const saved = await fs.readFile(f.file, 'utf8');
  f.controls.reply = async (called) => {
    const session = { ...first, directory: called === operation ? f.project.path : first.directory };
    return called === 'main-read' ? { session, archived: false } : session;
  };

  await expect(f.reopen().ensure(f.bot.id)).rejects.toMatchObject({ code: 'BOT_MAIN_SESSION_MISMATCH' });
  expect(await fs.readFile(f.file, 'utf8')).toBe(saved);
  expect(await f.owner.read(f.bot.id)).toEqual(first);
  expect(f.created).toHaveLength(1);
});

it('preserves the allocation when the ready write fails after successful native execution', async () => {
  const f = await fixture(); let failReady = false;
  const writeFile = fs.writeFile;
  const write = vi.spyOn(fs, 'writeFile').mockImplementation(async (file, bytes, options) => {
    if (failReady && isString(file) && file.startsWith(`${f.directory}/`) && file.endsWith('.tmp')) {
      throw Object.assign(new Error('Controlled disk full'), { code: 'ENOSPC' });
    }
    return writeFile(file, bytes, options);
  });
  f.controls.afterExecution = async () => { failReady = true; };
  try {
    await expect(f.owner.ensure(f.bot.id)).rejects.toHaveProperty('code', 'ENOSPC');
  } finally { write.mockRestore(); f.controls.afterExecution = null; }
  expect(await f.reopen().read(f.bot.id)).toBeNull();
  const createdId = f.created[0].id;
  expect(await f.reopen().botFor(createdId)).toBeNull();

  const recovered = await f.reopen().ensure(f.bot.id);
  expect(recovered.sessionId).toBe(createdId);
  expect(f.created).toHaveLength(1);
});

it('refuses allocation without a current registered project grant', async () => {
  const f = await fixture(); f.bot.projects = { removed: 'read' };
  expect(await f.owner.read(f.bot.id)).toBeNull();
  await expect(f.owner.ensure(f.bot.id)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  expect(f.requests).toEqual([]);
  expect(f.created).toEqual([]);
});

it('retains the ready identity when access to its captured setup project is revoked', async () => {
  const f = await fixture(); const first = await f.owner.ensure(f.bot.id);
  f.bot.projects = {};
  await expect(f.reopen().ensure(f.bot.id)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  expect(await f.owner.read(f.bot.id)).toEqual(first);
  expect(f.created).toHaveLength(1);
});

it.each(['legacy', 'malformed'])('preserves a %s mapping that cannot be adopted without creating another main', async (kind) => {
  const f = await fixture(); await fs.mkdir(f.directory, { recursive: true });
  const bytes = kind === 'legacy' ? JSON.stringify({ state: 'ready', capture: { ...f.request.capture,
    session: { ...f.request.capture.session, directory: f.project.path } } }) : '{"version":';
  await fs.writeFile(f.file, bytes);

  await expect(f.owner.ensure(f.bot.id)).rejects.toThrow();
  expect(await fs.readFile(f.file, 'utf8')).toBe(bytes);
  expect(f.clientDirectories).toEqual([]);
  expect(f.created).toEqual([]);
});
