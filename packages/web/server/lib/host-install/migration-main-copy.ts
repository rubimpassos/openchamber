import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fail } from './host-inputs.js';
import { missing, requirePhysicalDirectory } from './migration-copy.js';
import type { MigrationContext } from './migration-types.js';

type File = { readonly name: string; readonly digest: string };
async function fingerprint(context: MigrationContext, file: string, source: boolean) {
  await requirePhysicalDirectory(context.root, path.dirname(file));
  const handle = await fs.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.nlink !== 1 || source && before.uid !== context.owner.uid) {
      fail('migration_main_copy_unverified', 'Retained main data must be private regular files owned by the source account.');
    }
    const hash = createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
    const after = await handle.stat();
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      fail('migration_main_copy_changed', 'Retained main data changed during the stopped migration.');
    }
    return hash.digest('hex');
  } finally { await handle.close(); }
}
export async function mainTreeFiles(context: MigrationContext, directory: string, source: boolean): Promise<readonly File[]> {
  const files: File[] = [];
  const walk = async (current: string) => {
    await requirePhysicalDirectory(context.root, current);
    const stats = await fs.lstat(current).catch(missing);
    if (!stats || !stats.isDirectory() || source && stats.uid !== context.owner.uid) {
      fail('migration_main_copy_unverified', 'Retained main directories must be physical source-account directories.');
    }
    files.push({ name: `${path.relative(directory, current)}/`, digest: 'directory' });
    for (const name of (await fs.readdir(current)).sort()) {
      const file = path.join(current, name);
      const stat = await fs.lstat(file);
      if (stat.isDirectory()) await walk(file);
      else files.push({ name: path.relative(directory, file), digest: await fingerprint(context, file, source) });
      if (files.length > 10_000) fail('migration_main_copy_unverified', 'Retained main copy exceeds the migration entry bound.');
    }
  };
  await walk(directory);
  return files;
}
export async function mainDatabaseFiles(context: MigrationContext, directory: string, source: boolean): Promise<readonly File[]> {
  const files: File[] = [];
  for (const name of ['opencode.db', 'opencode.db-wal']) {
    const file = path.join(directory, name);
    if (!await fs.lstat(file).catch(missing)) {
      if (name === 'opencode.db' && source) fail('migration_main_database_missing', 'Retained main history requires the original OpenCode store.');
      continue;
    }
    files.push({ name, digest: await fingerprint(context, file, source) });
  }
  return files;
}
export const mainCopyDigest = (files: readonly File[]) => createHash('sha256').update(JSON.stringify(files)).digest('hex');
export function assertMainCopy(source: readonly File[], target: readonly File[], complete: boolean) {
  if (target.some((file) => !source.some((expected) => expected.name === file.name && expected.digest === file.digest))
    || complete && mainCopyDigest(source) !== mainCopyDigest(target)) {
    fail('migration_main_copy_conflict', 'Existing retained main data differs from the stopped source; no association was granted.');
  }
}
