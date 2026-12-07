import { createHash } from 'node:crypto';
import { SpaceError } from '../spaces/errors.js';
import { withBundleDirectory } from '../spaces/transfer-bundle.js';
import type { HostGit } from '../spaces/code-transfer.js';
import type { NativeCheckoutBinding } from './production-worktree-contracts.js';
import { refuseNativeReview as refuse } from './native-work-review-turn.js';
import { sha } from './services/contracts.js';

export const NATIVE_REVIEW_REPOSITORY_LIMITS = {
  entries: 10_000, manifestBytes: 2 * 1024 * 1024, blobBytes: 1024 * 1024,
  totalBytes: 16 * 1024 * 1024, timeoutMs: 10_000,
} as const;
export type NativeReviewRepositoryLimits = { readonly [Key in keyof typeof NATIVE_REVIEW_REPOSITORY_LIMITS]: number };
export type NativeReviewRepositoryEntry = {
  readonly path: string; readonly mode: '100644' | '100755' | '120000';
  readonly objectId: string; readonly bytes: number;
};
type Query = (args: string[], maxOutputBytes: number) => Promise<Buffer>;

async function withGit<Result>(binding: NativeCheckoutBinding, limits: NativeReviewRepositoryLimits,
  operation: (query: Query) => Promise<Result>): Promise<Result> {
  return withBundleDirectory({
    trust: [binding.directory], caps: { timeoutMs: limits.timeoutMs },
    environment: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      GIT_MASTER: '1', GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0' },
  }, async ({ git }: { readonly git: HostGit }) => {
    const signal = AbortSignal.timeout(limits.timeoutMs);
    const query: Query = async (args, maxOutputBytes) => {
      try {
        return Buffer.from(await git.output(binding.directory,
          ['-c', 'credential.helper=', '-c', 'protocol.allow=never', ...args],
          { maxOutputBytes: Math.max(1, maxOutputBytes), signal, stdoutEncoding: 'base64' }), 'base64');
      } catch (error) {
        if (error instanceof SpaceError && error.code === 'command_output_too_large') refuse('BOT_NATIVE_REVIEW_REPOSITORY_TOO_LARGE');
        if (error instanceof SpaceError) refuse('BOT_GIT_LOCAL_FAILED');
        throw error;
      }
    };
    return operation(query);
  });
}

const objectId = (type: 'commit' | 'blob', bytes: Buffer) =>
  createHash('sha1').update(`${type} ${bytes.length}\0`).update(bytes).digest('hex');

export function readNativeReviewTree(binding: NativeCheckoutBinding, resultSha: string, limits: NativeReviewRepositoryLimits) {
  return withGit(binding, limits, async (query) => {
    const commit = await query(['cat-file', 'commit', resultSha], 64 * 1024);
    if (objectId('commit', commit) !== resultSha) refuse('BOT_NATIVE_REVIEW_REPOSITORY_CHANGED');
    const treeSha = sha.parse(/^tree ([a-f0-9]{40})\n/.exec(commit.toString('utf8'))?.[1]);
    const raw = await query(['ls-tree', '-r', '-l', '-z', '--full-tree', treeSha], limits.manifestBytes);
    const text = raw.toString('utf8');
    if (!Buffer.from(text).equals(raw) || raw.length && raw.at(-1) !== 0) refuse('BOT_NATIVE_REVIEW_REPOSITORY_INVALID');
    const rows = text === '' ? [] : text.slice(0, -1).split('\0');
    if (rows.length > limits.entries) refuse('BOT_NATIVE_REVIEW_REPOSITORY_TOO_LARGE');
    const entries: NativeReviewRepositoryEntry[] = [];
    const paths = new Set<string>();
    let totalBytes = 0;
    for (const row of rows) {
      const match = /^(100644|100755|120000) blob ([a-f0-9]{40}) +(\d+)\t([\s\S]+)$/.exec(row);
      if (!match) refuse('BOT_NATIVE_REVIEW_REPOSITORY_UNSUPPORTED');
      const [, mode, id, size, name] = match;
      if (mode !== '100644' && mode !== '100755' && mode !== '120000' || !id || !size || !name
        || Buffer.byteLength(name) > 4096 || name.split('/').some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')
        || paths.has(name)) refuse('BOT_NATIVE_REVIEW_REPOSITORY_INVALID');
      const bytes = Number(size);
      if (!Number.isSafeInteger(bytes)) refuse('BOT_NATIVE_REVIEW_REPOSITORY_INVALID');
      totalBytes += bytes;
      if (bytes > limits.blobBytes || totalBytes > limits.totalBytes) refuse('BOT_NATIVE_REVIEW_REPOSITORY_TOO_LARGE');
      paths.add(name);
      entries.push(Object.freeze({ path: name, mode, objectId: id, bytes }));
    }
    return Object.freeze({ treeSha, entries: Object.freeze(entries), totalBytes });
  });
}

export function readNativeReviewBlob(binding: NativeCheckoutBinding, entry: NativeReviewRepositoryEntry, limits: NativeReviewRepositoryLimits) {
  return withGit(binding, limits, async (query) => {
    const bytes = await query(['cat-file', 'blob', entry.objectId], entry.bytes);
    if (bytes.length !== entry.bytes || objectId('blob', bytes) !== entry.objectId) refuse('BOT_NATIVE_REVIEW_REPOSITORY_CHANGED');
    return bytes;
  });
}
