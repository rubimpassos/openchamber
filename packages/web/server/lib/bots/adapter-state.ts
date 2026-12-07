import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { withSourceControlFileLock } from '../source-control/file-lock.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { hasSourceControlErrorCode } from '../source-control/input-guards.js';

type AdapterStateOptions<Value> = {
  readonly dataDir: string;
  readonly name: string;
  readonly schema: { parse(value: unknown): Value };
};

/** Private adapter records. File locks protect commits; owner locks protect effects. */
export function createBotAdapterState<Value>({ dataDir, name, schema }: AdapterStateOptions<Value>) {
  const directory = path.join(dataDir, 'bots', name);
  const fileFor = (key: unknown) => path.join(directory, `${digestMutationInput(key)}.json`);
  const load = async (file: string): Promise<Value | null> => {
    try { return schema.parse(JSON.parse(await fs.readFile(file, 'utf8'))); }
    catch (error) { if (hasSourceControlErrorCode(error) && error.code === 'ENOENT') return null; throw error; }
  };
  const read = (key: unknown) => withSourceControlFileLock(`${fileFor(key)}.lock`, () => load(fileFor(key)));
  const write = (key: unknown, value: unknown) => withSourceControlFileLock(`${fileFor(key)}.lock`, async () => {
    const parsed = schema.parse(value);
    const file = fileFor(key);
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, JSON.stringify(parsed), { mode: 0o600, flag: 'wx' });
      await fs.rename(temporary, file);
    } finally { await fs.rm(temporary, { force: true }); }
    return parsed;
  });
  const list = async () => {
    let names;
    try { names = await fs.readdir(directory); }
    catch (error) { if (hasSourceControlErrorCode(error) && error.code === 'ENOENT') return []; throw error; }
    const entries: Value[] = [];
    for (const name of names.filter((entry) => /^[a-f0-9]{64}\.json$/.test(entry))) {
      const file = path.join(directory, name);
      const entry = await withSourceControlFileLock(`${file}.lock`, () => load(file));
      if (entry) entries.push(entry);
    }
    return entries;
  };
  const own = <Result>(key: unknown, operation: () => Result | Promise<Result>) => {
    const traced = name === 'main-sessions' || name === 'work-sessions'
      || name === 'work-goal-lifecycle' || name === 'work-goal-authority';
    if (!traced) return withSourceControlFileLock(`${fileFor(key)}.owner.lock`, operation, { waitMs: 10_000 });
    const keyDigest = digestMutationInput(key);
    const startedAt = performance.now();
    console.log('[qa-owner-lock-trace]', JSON.stringify({ phase: 'wait-start', store: name, keyDigest }));
    let acquired = false;
    const pending = withSourceControlFileLock(`${fileFor(key)}.owner.lock`, async () => {
      acquired = true;
      console.log('[qa-owner-lock-trace]', JSON.stringify({
        phase: 'acquired', store: name, keyDigest, waitMs: performance.now() - startedAt,
      }));
      const callbackStartedAt = performance.now();
      try { return await operation(); }
      finally {
        console.log('[qa-owner-lock-trace]', JSON.stringify({
          phase: 'callback-finished', store: name, keyDigest, elapsedMs: performance.now() - callbackStartedAt,
        }));
      }
    }, { waitMs: 10_000 });
    return pending.then((result) => {
      console.log('[qa-owner-lock-trace]', JSON.stringify({
        phase: 'completed', store: name, keyDigest, elapsedMs: performance.now() - startedAt,
      }));
      return result;
    }, (cause: unknown) => {
      console.log('[qa-owner-lock-trace]', JSON.stringify({
        phase: 'failed', store: name, keyDigest, acquired, elapsedMs: performance.now() - startedAt,
        code: cause instanceof Error && 'code' in cause ? cause.code : undefined,
      }));
      throw cause;
    });
  };
  return { read, write, list, own };
}
