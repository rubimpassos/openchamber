import fs from 'node:fs/promises';
import path from 'node:path';
import { OpenCode } from '@opencode/client';
import { expect, it, vi } from 'vitest';
import { createBotMainSessions } from './main-sessions.js';
import { createOwnerBotMainSessions } from './owner-main-sessions.js';
import { fixture as executionFixture } from '../agent-server/bot-service-main.test-support.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { KNOWLEDGE_ENTRY_KEYS, describeBotPurpose } from '../session-knowledge/runtime.js';
import { isString } from '../shared/guards.js';

const fixture = async ({ chats = true } = {}) => {
  const f = await executionFixture({ configureExecution: ({ root }) => chats ? { chatsDir: path.join(root, 'chats') } : {} });
  const localOptions = { dataDir: f.deps.dataDir,
    clientFor: f.deps.clientFor, knowledge: f.deps.sessionKnowledgeRuntime, now: () => 17 };
  if (chats) localOptions.chatsDir = f.deps.chatsDir;
  const local = createBotMainSessions(localOptions);
  const retained = await local.ensure(f.bot.id, async () => ({
    title: f.bot.name, selection: f.request.capture.selection,
  }));
  const dataDir = path.join(f.root, 'owner');
  const directory = path.join(dataDir, 'bots/main-sessions');
  const name = `${digestMutationInput({ botId: f.bot.id })}.json`;
  await fs.mkdir(directory, { recursive: true });
  const bytes = await fs.readFile(path.join(f.deps.dataDir, 'bots/main-sessions', name), 'utf8');
  const file = path.join(directory, name);
  await fs.writeFile(file, bytes);
  const projects = [f.project];
  const options = { dataDir, upstream: f.upstream,
    readBot: async (id) => id === f.bot.id ? f.bot : null, listProjects: async () => projects,
    select: async () => { throw new Error('Retention must not select a model'); } };
  const transcript = [{ id: 'msg_retaineduser', type: 'user', text: 'Keep this question.' },
    { id: 'msg_retainedreply', type: 'assistant', text: 'Keep this answer.' }];
  f.nativeApp.get('/api/session/:id/message', (req, res) =>
    res.json({ data: req.params.id === retained.sessionId && f.sessions.has(req.params.id) ? transcript : [], cursor: {} }));
  const native = OpenCode.make({ baseUrl: f.nativeOrigin });
  return { ...f, retained, file, bytes, directory, projects, transcript, owner: createOwnerBotMainSessions(options),
    reopen: () => createOwnerBotMainSessions(options),
    readTranscript: (sessionID) => native.message.list({ sessionID, limit: 10 }) };
};

it.each([true, false])('adopts the exact retained main and transcript across owner and agent restart, configured Chats = %s', async (chats) => {
  const f = await fixture({ chats });
  await expect(f.main.read(f.bot.id)).rejects.toMatchObject({ code: 'BOT_MAIN_CAPTURE_MISMATCH' });
  f.instructions.clear();

  const [first, concurrent] = await Promise.all([f.owner.ensure(f.bot.id), f.reopen().ensure(f.bot.id)]);
  await f.restart();
  const reopened = f.reopen();
  expect(await reopened.ensure(f.bot.id)).toEqual(f.retained);
  expect(first).toEqual(f.retained);
  expect(concurrent).toEqual(f.retained);
  expect(await reopened.read(f.bot.id)).toEqual(f.retained);
  expect(await reopened.botFor(f.retained.sessionId)).toBe(f.bot.id);
  expect(await f.readTranscript(first.sessionId)).toMatchObject({ data: f.transcript });
  expect(f.created.map(({ id }) => id)).toEqual([f.retained.sessionId]);
  expect(f.instructions.has(KNOWLEDGE_ENTRY_KEYS.lead)).toBe(true);
  expect(f.requests.filter(({ operation }) => operation === 'main-ensure')).toEqual([]);
});

it('retries an interrupted adoption acknowledgement with the same identity after both owners restart', async () => {
  const f = await fixture();
  f.controls.afterExecution = async () => { throw Object.assign(new Error('Controlled lost acknowledgement'), { code: 'BOT_EXECUTION_FAILED' }); };
  await expect(f.owner.ensure(f.bot.id)).rejects.toHaveProperty('code', 'BOT_EXECUTION_FAILED');
  const sent = f.requests[0];
  expect(await fs.readFile(f.file, 'utf8')).toBe(f.bytes);
  expect(await f.reopen().read(f.bot.id)).toBeNull();
  f.controls.afterExecution = null;
  f.bot.name = 'Renamed after interrupted acknowledgement';
  await f.restart();

  expect(await f.reopen().ensure(f.bot.id)).toEqual(f.retained);
  expect(f.requests[1]).toEqual({ ...sent, input: { ...sent.input, purpose: { name: f.bot.name, mission: f.bot.mission } } });
  expect(sent.operation).toBe('main-adopt');
  expect(sent.input).toEqual({ ...f.request, purpose: { name: 'Bot', mission: f.bot.mission },
    directoryDigest: digestMutationInput(f.retained.directory) });
  expect(f.instructions.get(KNOWLEDGE_ENTRY_KEYS.botPurpose)).toBe(describeBotPurpose(f.bot));
  expect(await f.readTranscript(f.retained.sessionId)).toMatchObject({ data: f.transcript });
  expect(f.created.map(({ id }) => id)).toEqual([f.retained.sessionId]);
});

it('retains the local record after a failed conversion write and reuses the acknowledged agent receipt', async () => {
  const f = await fixture(); const writeFile = fs.writeFile;
  const write = vi.spyOn(fs, 'writeFile').mockImplementation(async (file, bytes, options) => {
    if (isString(file) && file.startsWith(`${f.directory}/`) && file.endsWith('.tmp')) {
      throw Object.assign(new Error('Controlled disk full'), { code: 'ENOSPC' });
    }
    return writeFile(file, bytes, options);
  });
  try { await expect(f.owner.ensure(f.bot.id)).rejects.toHaveProperty('code', 'ENOSPC'); }
  finally { write.mockRestore(); }
  expect(await fs.readFile(f.file, 'utf8')).toBe(f.bytes);
  await f.restart();
  expect(await f.reopen().ensure(f.bot.id)).toEqual(f.retained);
  expect(f.created).toHaveLength(1);
});

it.each([
  ['missing', 'BOT_MAIN_RETAINED_SESSION_MISSING'],
  ['unavailable', 'BOT_EXECUTION_FAILED'],
  ['child', 'BOT_MAIN_SESSION_MISMATCH'],
  ['id', 'BOT_MAIN_SESSION_MISMATCH'],
  ['directory', 'BOT_MAIN_SESSION_MISMATCH'],
  ['bot', 'BOT_MAIN_SESSION_MISMATCH'],
  ['lead', 'BOT_MAIN_SESSION_MISMATCH'],
  ['role', 'BOT_EXECUTION_FAILED'],
  ['source', 'BOT_EXECUTION_FAILED'],
  ['archived', 'BOT_MAIN_SESSION_ARCHIVED'],
  ['agent archived', 'BOT_MAIN_SESSION_ARCHIVED'],
  ['knowledge', 'BOT_MAIN_KNOWLEDGE_UNAVAILABLE'],
])('preserves the retained mapping and transcript when native %s prevents adoption', async (condition, code) => {
  const f = await fixture(); const info = f.sessions.get(f.retained.sessionId);
  if (condition === 'missing') f.sessions.delete(f.retained.sessionId);
  if (condition === 'unavailable') f.controls.readStatus = 503;
  if (condition === 'child') info.parentID = 'ses_parent';
  if (condition === 'id') f.sessions.set(f.retained.sessionId, { ...info, id: 'ses_other' });
  if (condition === 'directory') info.location.directory = f.project.path;
  if (condition === 'bot') info.metadata.openchamber.automation.botId = 'other';
  if (condition === 'lead') info.metadata.openchamber.lead.at++;
  if (condition === 'role') info.metadata.openchamber.automation.role = 'work';
  if (condition === 'source') info.metadata.openchamber.automation.source = 'task';
  if (condition === 'archived') info.time = { archived: 99 };
  if (condition === 'agent archived') { f.deps.isSessionArchived = async () => true; await f.restart(); }
  if (condition === 'knowledge') f.controls.knowledge = false;

  await expect(f.owner.ensure(f.bot.id)).rejects.toHaveProperty('code', code);
  expect(await fs.readFile(f.file, 'utf8')).toBe(f.bytes);
  expect(f.created.map(({ id }) => id)).toEqual([f.retained.sessionId]);
  expect(await f.send('main-read')).toMatchObject({ status: 409 });
  if (condition !== 'missing') expect(await f.readTranscript(f.retained.sessionId)).toMatchObject({ data: f.transcript });
});

it.each(['allocating', 'unsupported directory', 'wrong bot', 'revoked grant', 'duplicate owner project', 'disabled bot',
  'unregistered agent project', 'duplicate agent project'])('surfaces %s without replacing the retained local record', async (condition) => {
  const f = await fixture(); const old = JSON.parse(f.bytes);
  let code = 'BOT_PROJECT_ACCESS_REQUIRED';
  if (condition === 'allocating') { old.state = 'allocating'; f.sessions.clear(); code = 'BOT_MAIN_RETAINED_NOT_READY'; }
  if (condition === 'unsupported directory') { old.capture.session.directory = f.project.path; code = 'BOT_MAIN_RETAINED_DIRECTORY_UNSUPPORTED'; }
  if (condition === 'wrong bot') { old.capture.botId = 'other'; code = 'BOT_MAIN_CAPTURE_MISMATCH'; }
  if (condition === 'revoked grant') f.bot.projects = {};
  if (condition === 'duplicate owner project') f.projects.push(f.project);
  if (condition === 'disabled bot') f.bot.enabled = false;
  if (condition === 'unregistered agent project') { f.controls.registered = false; code = 'agent_project_unregistered'; }
  if (condition === 'duplicate agent project') {
    f.deps.listProjects = async () => [f.project, f.project]; await f.restart(); code = 'agent_project_unregistered';
  }
  const bytes = JSON.stringify(old); await fs.writeFile(f.file, bytes);
  const before = f.clientDirectories.length;

  await expect(f.owner.ensure(f.bot.id)).rejects.toHaveProperty('code', code);
  expect(await fs.readFile(f.file, 'utf8')).toBe(bytes);
  expect(f.clientDirectories).toHaveLength(before);
  expect(f.created).toHaveLength(1);
});

it('refuses a different execution receipt without overwriting either mapping', async () => {
  const f = await fixture();
  const receiptFile = path.join(f.deps.dataDir, 'bots/agent-main-executions',
    `${digestMutationInput({ sessionId: f.retained.sessionId })}.json`);
  const different = { ...f.request, capture: { ...f.request.capture, title: 'Different capture' } };
  expect(await f.send('main-ensure', different)).toMatchObject({ status: 200 });
  const receipt = await fs.readFile(receiptFile, 'utf8');
  await expect(f.owner.ensure(f.bot.id)).rejects.toHaveProperty('code', 'BOT_MAIN_CAPTURE_MISMATCH');
  expect(await fs.readFile(receiptFile, 'utf8')).toBe(receipt);
  expect(await fs.readFile(f.file, 'utf8')).toBe(f.bytes);
});

it('requires a prior matching receipt to be ready and preserves its ordinary boot recovery', async () => {
  const f = await fixture(); f.controls.knowledge = false;
  await expect(f.main.ensure(f.bot.id)).rejects.toHaveProperty('code', 'BOT_MAIN_KNOWLEDGE_UNAVAILABLE');
  f.controls.knowledge = true; await f.restart();
  await expect(f.owner.ensure(f.bot.id)).rejects.toHaveProperty('code', 'BOT_MAIN_RETAINED_NOT_READY');
  expect(await fs.readFile(f.file, 'utf8')).toBe(f.bytes);

  expect(await f.main.ensure(f.bot.id)).toEqual(f.retained);
  expect(await f.reopen().ensure(f.bot.id)).toEqual(f.retained);
  expect(f.created).toHaveLength(1);
});

it('adopts retained legacy home even when the agent now has a configured Chats root', async () => {
  const f = await fixture({ chats: false });
  f.deps.chatsDir = path.join(f.root, 'new-chats'); await f.restart();
  expect(await f.owner.ensure(f.bot.id)).toEqual(f.retained);
  await f.restart();
  expect(await f.reopen().ensure(f.bot.id)).toEqual(f.retained);
  expect(await f.readTranscript(f.retained.sessionId)).toMatchObject({ data: f.transcript });
  expect(f.created).toHaveLength(1);
});

it.each(['sessionId', 'createdAt', 'directory'])('rejects an adoption acknowledgement with a different %s', async (field) => {
  const f = await fixture();
  f.controls.reply = async () => ({ ...f.retained, [field]: field === 'sessionId' ? 'ses_other'
    : field === 'createdAt' ? 99 : f.project.path });
  await expect(f.owner.ensure(f.bot.id)).rejects.toHaveProperty('code', 'BOT_EXECUTION_UNRELATED_REPLY');
  expect(await fs.readFile(f.file, 'utf8')).toBe(f.bytes);
  expect(f.created).toHaveLength(1);
});

it('ignores other retained Bot records when resolving a verified split main', async () => {
  const f = await fixture();
  const otherFile = path.join(f.directory, `${digestMutationInput({ botId: 'other' })}.json`);
  const other = JSON.stringify({ ...JSON.parse(f.bytes), capture: { ...JSON.parse(f.bytes).capture,
    botId: 'other', session: { ...f.retained, sessionId: 'ses_other' } } });
  await fs.writeFile(otherFile, other);
  expect(await f.owner.ensure(f.bot.id)).toEqual(f.retained);
  expect(await f.owner.botFor(f.retained.sessionId)).toBe(f.bot.id);
  expect(await f.owner.botFor('ses_other')).toBeNull();
  expect(await f.owner.readyCaptures()).toEqual([f.request]);
  expect(await fs.readFile(otherFile, 'utf8')).toBe(other);
});

it.each(['directory', 'transcript', 'metadata', 'permissions'])('rejects caller-selected %s in the migration-only input', async (field) => {
  const f = await fixture(); const before = f.clientDirectories.length;
  expect(await f.send('main-adopt', { ...f.request, directoryDigest: digestMutationInput(f.retained.directory),
    [field]: field === 'directory' ? f.project.path : 'untrusted' })).toMatchObject({ status: 400 });
  expect(f.clientDirectories).toHaveLength(before);
  expect(f.created).toHaveLength(1);
});
