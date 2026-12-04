import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { AGENT, fakeSystem, FRONT, hostRoot, OWNER } from './fake-system.test-support.js';
import { migrateAccounts } from './migrate-accounts.js';
import { botMainMigrationKey, isBotMainMigration } from './bot-main-migration.js';
import { allocateBotMainSession } from '../bots/main-sessions.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';

const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const write = async (file, bytes) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, bytes); };
const fixture = async (placement = 'chats') => {
  const root = await hostRoot(cleanups);
  const system = fakeSystem(root); system.isActive = async () => 'inactive';
  const source = path.join(root, OWNER.home, '.config/openchamber');
  const envFile = path.join(root, 'etc/openchamber/openchamber.env');
  const hash = createHash('sha256').update('bot').digest('hex').slice(0, 32);
  const oldChats = placement === 'configured' ? '/srv/retained-chats' : path.join(OWNER.home, '.config/openchamber/chats');
  if (placement === 'configured') await write(envFile, `OPENCHAMBER_CHATS_DIR="${oldChats}"\n`);
  const oldDirectory = placement === 'legacy' ? path.join(OWNER.home, '.config/openchamber/bots/home', hash) : path.join(oldChats, 'bots', hash);
  const allocation = allocateBotMainSession('bot', {
    title: 'Retained', selection: { providerID: 'fixture', modelID: 'retained', agent: 'build' },
  }, 17);
  const record = { state: 'ready', capture: { ...allocation, session: { ...allocation.session, directory: oldDirectory } } };
  const key = botMainMigrationKey('bot');
  const file = path.join(source, 'bots/main-sessions', `${key}.json`);
  const bytes = ` ${JSON.stringify(record)}\n`;
  const oldDatabase = path.join(root, OWNER.home, '.local/share/opencode/opencode.db');
  const newDatabase = path.join(root, AGENT.home, '.local/share/opencode/opencode.db');
  const target = path.join(root, AGENT.home, '.config/openchamber/chats/bots', hash);
  const association = path.join(root, FRONT.home, '.config/openchamber/bots/main-migrations', `${key}.json`);
  await write(file, bytes);
  await write(path.join(root, oldDirectory, 'marker.txt'), 'Retained exact chat directory');
  await write(oldDatabase, Buffer.from('Synthetic native store bytes'));
  return { root, source, file, bytes, record, target, association, oldDirectory, oldDatabase, newDatabase,
    options: { root, system, envFile, accounts: { human: { ...OWNER, uid: process.getuid() }, front: FRONT, agent: AGENT } } };
};

it.each(['chats', 'legacy', 'configured'])('associates only the exact ready %s capture after verified account copies', async (placement) => {
  const f = await fixture(placement);
  await migrateAccounts(f.options);
  const migration = JSON.parse(await fs.readFile(f.association, 'utf8'));
  expect(isBotMainMigration(migration)).toBe(true);
  expect(migration.record).toEqual(f.record);
  expect(migration.directoryDigest).toBe(digestMutationInput(f.oldDirectory));
  expect(path.join(f.root, migration.destination)).toBe(f.target);
  expect(await fs.readFile(path.join(f.target, 'marker.txt'), 'utf8')).toBe('Retained exact chat directory');
  expect(await fs.readFile(f.newDatabase)).toEqual(await fs.readFile(f.oldDatabase));
  expect(await fs.readFile(f.file, 'utf8')).toBe(f.bytes);
  expect(await fs.readFile(path.join(f.root, f.oldDirectory, 'marker.txt'), 'utf8')).toBe('Retained exact chat directory');
  const saved = await fs.readFile(f.association, 'utf8');
  await migrateAccounts(f.options);
  expect(await fs.readFile(f.association, 'utf8')).toBe(saved);
});

it.each([
  ['conflicting tree', 'migration_main_copy_conflict'], ['conflicting database', 'migration_main_copy_conflict'],
  ['conflicting association', 'migration_bots_conflict'], ['extra destination file', 'migration_main_copy_conflict'],
  ['missing database', 'migration_main_database_missing'], ['missing directory', 'migration_main_copy_unverified'],
  ['unsupported', 'migration_main_directory_unsupported'], ['allocating', 'migration_main_not_ready'],
  ['relative configured root', 'migration_main_directory_unsupported'], ['directory alias', 'migration_destination_link'],
])('refuses %s before publishing a retained-main association', async (condition, code) => {
    const f = await fixture();
    if (condition === 'conflicting tree') await write(path.join(f.target, 'marker.txt'), 'Keep different destination');
    if (condition === 'conflicting database') await write(f.newDatabase, 'Keep different native store');
    if (condition === 'conflicting association') await write(f.association, '{"version":1,"different":"Keep"}');
    if (condition === 'extra destination file') await write(path.join(f.target, 'extra.txt'), 'Keep unrelated data');
    if (condition === 'missing database') await fs.unlink(f.oldDatabase);
    if (condition === 'missing directory') await fs.rename(path.join(f.root, f.oldDirectory), `${path.join(f.root, f.oldDirectory)}-kept`);
    if (condition === 'relative configured root') await write(f.options.envFile, 'OPENCHAMBER_CHATS_DIR=relative');
    if (condition === 'directory alias') {
      const original = path.join(f.root, f.oldDirectory);
      await fs.rename(original, `${original}-kept`); await fs.symlink(`${original}-kept`, original);
    }
    if (condition === 'unsupported' || condition === 'allocating') {
      const record = structuredClone(f.record);
      if (condition === 'unsupported') record.capture.session.directory = '/unsupported/retained-main';
      else record.state = 'allocating';
      await fs.writeFile(f.file, JSON.stringify(record));
    }
    const before = await fs.readFile(f.file, 'utf8');
    await expect(migrateAccounts(f.options)).rejects.toHaveProperty('code', code);
    expect(await fs.readFile(f.file, 'utf8')).toBe(before);
    if (condition === 'conflicting association') expect(await fs.readFile(f.association, 'utf8')).toBe('{"version":1,"different":"Keep"}');
    else await expect(fs.stat(f.association)).rejects.toHaveProperty('code', 'ENOENT');
    if (condition === 'conflicting tree') expect(await fs.readFile(path.join(f.target, 'marker.txt'), 'utf8')).toBe('Keep different destination');
    if (condition === 'conflicting database') expect(await fs.readFile(f.newDatabase, 'utf8')).toBe('Keep different native store');
  });

it('never promotes old migration hints into installer-owned associations', async () => {
  const f = await fixture();
  await fs.unlink(f.file);
  const copiedHint = path.join(f.source, 'bots/main-migrations', path.basename(f.association));
  await write(copiedHint, '{"version":1,"oldHint":"Keep as source only"}');
  const result = await migrateAccounts(f.options);
  expect(result.files).toContainEqual(expect.objectContaining({ source: path.dirname(copiedHint), target: null, status: 'skipped' }));
  await expect(fs.stat(f.association)).rejects.toHaveProperty('code', 'ENOENT');
  expect(await fs.readFile(copiedHint, 'utf8')).toBe('{"version":1,"oldHint":"Keep as source only"}');
});

it('plans retained associations without publishing or copying during dry run', async () => {
  const f = await fixture('legacy');
  const result = await migrateAccounts({ ...f.options, dryRun: true, say: () => {} });
  expect(result.files).toContainEqual(expect.objectContaining({ target: f.association, status: 'planned' }));
  await expect(fs.stat(f.association)).rejects.toHaveProperty('code', 'ENOENT');
  await expect(fs.stat(f.target)).rejects.toHaveProperty('code', 'ENOENT');
  expect(await fs.readFile(f.file, 'utf8')).toBe(f.bytes);
});
