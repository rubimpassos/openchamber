import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fail, isRecord } from './host-inputs.js';
import { botMainDirectoryDigest, botMainMigrationKey, isBotMainMigration, isReadyBotMain } from './bot-main-migration.js';
import type { BotMainMigration } from './bot-main-migration.js';
import { assertMainCopy, mainCopyDigest, mainDatabaseFiles, mainTreeFiles } from './migration-main-copy.js';
import { copyEntry, entries, missing, parseMigrationRecord, readOwned, writeSplitJson } from './migration-copy.js';
import type { MigrationContext } from './migration-types.js';

type Placement = { readonly oldData: string; readonly oldChats: string; readonly agentHome: string };
export async function prepareBotMainMigration(context: MigrationContext, placement: Placement) {
  const { root, source, frontData, owner } = context;
  const rooted = (file: string) => path.join(root, file);
  const mainDirectory = path.join(source, 'bots/main-sessions');
  const records: { readonly file: string; readonly migration: BotMainMigration;
    readonly bytes: string; readonly source: string; readonly target: string; readonly files: Awaited<ReturnType<typeof mainTreeFiles>> }[] = [];
  const oldDatabase = rooted(path.join(owner.home, '.local/share/opencode'));
  const newDatabase = rooted(path.join(placement.agentHome, '.local/share/opencode'));
  const names = (await entries(mainDirectory)).filter((name) => /^[a-f0-9]{64}\.json$/.test(name));
  if (names.length > 256) fail('migration_main_copy_unverified', 'Retained main migration exceeds the Bot count bound.');
  if (!names.length) return async () => {};
  if (!path.isAbsolute(placement.oldChats)) fail('migration_main_directory_unsupported', 'The old configured Chats directory must be an absolute installer input.');
  const database = await mainDatabaseFiles(context, oldDatabase, true);
  const existingDatabase = await fs.lstat(newDatabase).catch(missing) ? await mainDatabaseFiles(context, newDatabase, false) : [];
  assertMainCopy(database, existingDatabase, false);
  for (const name of names) {
    const file = path.join(mainDirectory, name);
    const stats = await fs.lstat(file);
    if (!stats.isFile() || stats.nlink !== 1 || stats.size > 1_048_576) {
      fail('migration_main_capture_invalid', 'A retained main capture must be a bounded private regular file.');
    }
    const bytes = await readOwned(file, owner);
    if (bytes === null) fail('migration_main_capture_invalid', 'The retained main capture could not be read.');
    const record = parseMigrationRecord(bytes);
    if (isRecord(record) && record['state'] === 'allocating') fail('migration_main_not_ready', 'A retained local main allocation must be resolved before separation.');
    if (!isReadyBotMain(record) || name !== `${botMainMigrationKey(record.capture.botId)}.json`) {
      fail('migration_main_capture_invalid', 'A retained main record does not have one exact ready Bot capture.');
    }
    const hash = createHash('sha256').update(record.capture.botId).digest('hex').slice(0, 32);
    const supported = [path.join(placement.oldChats, 'bots', hash), path.join(placement.oldData, 'bots/home', hash)];
    if (!supported.includes(record.capture.session.directory)) fail('migration_main_directory_unsupported', 'Retained main directory is not an exact installer-derived address.');
    const from = rooted(record.capture.session.directory);
    const destination = path.join(placement.agentHome, '.config/openchamber/chats/bots', hash);
    const target = rooted(destination);
    const files = await mainTreeFiles(context, from, true);
    if (await fs.lstat(target).catch(missing)) assertMainCopy(files, await mainTreeFiles(context, target, false), false);
    const migration: BotMainMigration = { version: 1, record, directoryDigest: botMainDirectoryDigest(record.capture.session.directory),
      destination, copy: { database: mainCopyDigest(database), tree: mainCopyDigest(files) } };
    if (!isBotMainMigration(migration)) fail('migration_main_capture_invalid', 'Retained main migration association is invalid.');
    const mapping = path.join(frontData, 'bots/main-migrations', name);
    const existing = await fs.lstat(mapping).catch(missing);
    if (existing && existing.nlink !== 1) fail('migration_main_copy_unverified', 'Retained main associations must be private regular files.');
    await writeSplitJson(context, { source: file, target: mapping,
      value: migration, account: 'front', kind: 'front-door' }, true);
    records.push({ file, bytes, migration, source: from, target, files });
  }
  return async () => {
    if (!context.dryRun) {
      assertMainCopy(database, await mainDatabaseFiles(context, oldDatabase, true), true);
      assertMainCopy(database, await mainDatabaseFiles(context, newDatabase, false), true);
    }
    for (const record of records) {
      await copyEntry(context, { source: record.source, target: record.target, account: 'agent', kind: 'agent' });
      if (!context.dryRun) {
        assertMainCopy(record.files, await mainTreeFiles(context, record.source, true), true);
        assertMainCopy(record.files, await mainTreeFiles(context, record.target, false), true);
      }
    }
    for (const record of records) if (await readOwned(record.file, owner) !== record.bytes) {
      fail('migration_main_copy_changed', 'The retained main capture changed during the stopped migration.');
    }
    for (const record of records) await writeSplitJson(context, { source: record.file,
      target: path.join(frontData, 'bots/main-migrations', path.basename(record.file)),
      value: record.migration, account: 'front', kind: 'front-door' });
  };
}
