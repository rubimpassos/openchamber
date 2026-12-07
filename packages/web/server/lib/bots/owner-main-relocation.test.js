import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { fixture } from './owner-main-relocation.test-support.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { describeBotPurpose, KNOWLEDGE_ENTRY_KEYS } from '../session-knowledge/runtime.js';

it.each([false, true])('relocates the exact installer-associated root and original transcript, legacy=%s', async (legacy) => {
  const f = await fixture({ legacy });
  const main = await f.owner.ensure(f.bot.id);
  expect(main).toEqual({ ...f.retained, directory: f.migration.destination });
  expect(f.transcript.slice(0, f.messages.length)).toEqual(f.messages);
  expect(f.moves).toEqual([{ sessionId: f.retained.sessionId, destination: main.directory, context: main.directory }]);
  expect(f.clientDirectories).not.toContain(f.retained.directory);
  expect(f.created.map(({ id }) => id)).toEqual([f.retained.sessionId]);
  const migration = await fs.readFile(f.migrationFile, 'utf8');
  f.bot.name = 'Catalog guide';
  f.bot.mission = 'Explain the controlled catalog labels.';
  await f.restart();
  expect(await f.reopen().ensure(f.bot.id)).toEqual(main);
  expect(await f.reopen().botFor(main.sessionId)).toBe(f.bot.id);
  expect(f.moves).toHaveLength(1);
  expect(f.instructions.get(KNOWLEDGE_ENTRY_KEYS.botPurpose)).toBe(describeBotPurpose(f.bot));
  expect(await fs.readFile(f.migrationFile, 'utf8')).toBe(migration);
  const receipt = JSON.parse(await fs.readFile(path.join(f.deps.dataDir, 'bots/agent-main-executions',
    `${digestMutationInput({ sessionId: main.sessionId })}.json`), 'utf8'));
  expect(receipt.migration).toEqual(f.migration);
  expect(await fs.readFile(path.join(main.directory, 'marker.txt'), 'utf8')).toBe('Exact retained directory');
  expect(await fs.readFile(path.join(f.hiddenHome, path.relative(f.humanHome, f.retained.directory), 'marker.txt'), 'utf8')).toBe('Exact retained directory');
});

it.each(['lost move response', 'lost service acknowledgement', 'knowledge unavailable'])(
  'resumes %s from the same receipt and skips a move already proved at its exact destination', async (condition) => {
    const f = await fixture();
    if (condition === 'lost move response') f.moveControls.drop = true;
    if (condition === 'lost service acknowledgement') {
      f.controls.afterExecution = async () => { throw Object.assign(new Error('Controlled missing acknowledgement'), { code: 'BOT_EXECUTION_FAILED' }); };
    }
    if (condition === 'knowledge unavailable') f.controls.knowledge = false;
    await expect(f.owner.ensure(f.bot.id)).rejects.toHaveProperty('code');
    expect(await fs.readFile(f.file, 'utf8')).toBe(f.bytes);
    expect(f.moves).toHaveLength(1);
    expect(await f.reopen().read(f.bot.id)).toBeNull();
    if (condition === 'lost move response') {
      expect(await f.send('main-adopt', { ...f.request, directoryDigest: digestMutationInput(f.migration.destination) }))
        .toMatchObject({ status: 409, body: { code: 'BOT_MAIN_RETAINED_NOT_READY' } });
    }
    f.moveControls.drop = false; f.controls.afterExecution = null; f.controls.knowledge = true;
    await f.restart();
    expect(await f.reopen().ensure(f.bot.id)).toEqual({ ...f.retained, directory: f.migration.destination });
    expect(f.moves).toHaveLength(1);
    expect(f.transcript).toEqual([...f.messages, { id: 'msg_nativemove', type: 'location-switched', location: { directory: f.migration.destination } }]);
    expect(f.created).toHaveLength(1);
  });

it.each(['missing association', 'wrong capture', 'wrong destination', 'native missing', 'native child', 'native bot',
  'native lead', 'native directory', 'native archived', 'app archived', 'app archive unavailable',
  'revoked grant', 'unregistered project', 'source available'])(
  'refuses %s before native move or main synchronization', async (condition) => {
    const f = await fixture();
    const info = f.sessions.get(f.retained.sessionId);
    const migration = structuredClone(f.migration);
    if (condition === 'missing association') await fs.unlink(f.migrationFile);
    if (condition === 'wrong capture') migration.record.capture.title = 'Different captured title';
    if (condition === 'wrong destination') migration.destination = path.join(f.root, 'unrelated');
    if (condition === 'wrong capture' || condition === 'wrong destination') await fs.writeFile(f.migrationFile, JSON.stringify(migration));
    if (condition === 'native missing') f.sessions.delete(f.retained.sessionId);
    if (condition === 'native child') info.parentID = 'ses_parent';
    if (condition === 'native bot') info.metadata.openchamber.automation.botId = 'other';
    if (condition === 'native lead') info.metadata.openchamber.lead.at++;
    if (condition === 'native directory') info.location.directory = f.project.path;
    if (condition === 'native archived') info.time = { archived: 99 };
    if (condition === 'app archived') { f.deps.isSessionArchived = async () => true; await f.restart(); }
    if (condition === 'app archive unavailable') { f.deps.isSessionArchived = undefined; await f.restart(); }
    if (condition === 'revoked grant') f.bot.projects = {};
    if (condition === 'unregistered project') f.controls.registered = false;
    if (condition === 'source available') await fs.rename(f.hiddenHome, f.humanHome);
    f.instructions.clear();
    await expect(f.owner.ensure(f.bot.id)).rejects.toHaveProperty('code');
    expect(await fs.readFile(f.file, 'utf8')).toBe(f.bytes);
    expect(f.moves).toEqual([]);
    expect(f.instructions.size).toBe(0);
    expect(f.created).toHaveLength(1);
    expect(f.clientDirectories).not.toContain(f.retained.directory);
  });

it('retains the association when archival occurs after the native move and before ready commit', async () => {
  const f = await fixture();
  let archived = false;
  f.deps.isSessionArchived = async () => archived;
  await f.restart();
  f.moveControls.afterMove = async () => { archived = true; };
  await expect(f.owner.ensure(f.bot.id)).rejects.toHaveProperty('code', 'BOT_MAIN_SESSION_ARCHIVED');
  expect(await fs.readFile(f.file, 'utf8')).toBe(f.bytes);
  expect(f.moves).toHaveLength(1);
  archived = false; f.moveControls.afterMove = null;
  expect(await f.reopen().ensure(f.bot.id)).toEqual({ ...f.retained, directory: f.migration.destination });
  expect(f.moves).toHaveLength(1);
});

it('refuses an unknown or allocating receipt instead of overwriting it through migration', async () => {
  const f = await fixture();
  await expect(f.main.ensure(f.bot.id)).rejects.toHaveProperty('code', 'BOT_MAIN_SESSION_MISMATCH');
  const receipt = path.join(f.deps.dataDir, 'bots/agent-main-executions',
    `${digestMutationInput({ sessionId: f.retained.sessionId })}.json`);
  const bytes = await fs.readFile(receipt, 'utf8');
  await expect(f.owner.ensure(f.bot.id)).rejects.toHaveProperty('code', 'BOT_MAIN_CAPTURE_MISMATCH');
  expect(await fs.readFile(receipt, 'utf8')).toBe(bytes);
  expect(await fs.readFile(f.file, 'utf8')).toBe(f.bytes);
  expect(f.moves).toEqual([]);
  expect(f.created).toHaveLength(1);
});
