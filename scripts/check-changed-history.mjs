import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LINTABLE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
// Git quotes a name with non-ASCII letters by default, and a quoted name ends in no known extension.
const git = (args, root) => execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
  cwd: root, env: { ...process.env, GIT_MASTER: '1' }, encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
});

export const readBases = (argv, root = REPO_ROOT) => {
  const refs = [];
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] !== '--base') continue;
    const ref = argv[++index];
    if (!ref || ref.startsWith('-')) throw new Error('--base requires a commit reference');
    refs.push(ref);
  }
  if (refs.length === 0) refs.push(git(['merge-base', 'HEAD', 'origin/main'], root).trim());
  return [...new Set(refs.map((ref) => git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], root).trim()))];
};

/** Old path of every move, including a body moved behind a rewritten entry. */
export const parseRenames = (nameStatus) => {
  const renames = new Map();
  const entries = nameStatus.split(/\r?\n/).map((line) => line.split('\t'));
  const rewritten = new Set(entries.filter(([status]) => /^M\d+$/.test(status)).map(([, file]) => file));
  const copies = new Map();
  for (const [status, from] of entries) {
    if (status?.startsWith('C')) copies.set(from, (copies.get(from) ?? 0) + 1);
  }
  for (const [status, from, to] of entries) {
    if (from && to && (status?.startsWith('R') || (status?.startsWith('C') && rewritten.has(from) && copies.get(from) === 1))) {
      renames.set(to, from);
    }
  }
  return renames;
};

export const compareHistory = (base, root = REPO_ROOT) => {
  const changes = git(['diff', '--break-rewrites', '--find-copies', '-l10000', '--name-status', base], root);
  const entries = changes.split(/\r?\n/).map((line) => line.split('\t'));
  return {
    base,
    renames: parseRenames(changes),
    files: entries.filter(([status]) => /^[AMRC]/.test(status)).map((entry) => entry.at(-1)).filter((file) => LINTABLE_FILE.test(file)),
    deleted: entries.filter(([status]) => status === 'D').map(([, file]) => file).filter((file) => LINTABLE_FILE.test(file)),
  };
};

export const listChangedFiles = (histories, root = REPO_ROOT) => {
  const untracked = git(['ls-files', '--others', '--exclude-standard'], root).split(/\r?\n/);
  return [...new Set([...histories.flatMap(({ files }) => files), ...untracked])].filter((file) => LINTABLE_FILE.test(file));
};

export const readAtBase = (base, file, root = REPO_ROOT) => {
  try {
    return git(['show', `${base}:${file}`], root);
  } catch (error) {
    if (error.status === 128 && /does not exist in|exists on disk, but not in/.test(String(error.stderr))) return null;
    throw error;
  }
};

/** Existing blobs at base, one git batch. Missing paths are omitted. */
export function* readBaseBlobs(base, files, root = REPO_ROOT) {
  if (!files.length) return;
  const specs = files.map((file) => `${base}:${file}`);
  let data;
  try {
    data = execFileSync('git', ['cat-file', '--batch'], {
      cwd: root,
      env: { ...process.env, GIT_MASTER: '1' },
      input: `${specs.join('\n')}\n`,
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    if (error.code !== 'ENOBUFS' || files.length === 1) throw error;
    const middle = Math.floor(files.length / 2);
    yield* readBaseBlobs(base, files.slice(0, middle), root);
    yield* readBaseBlobs(base, files.slice(middle), root);
    return;
  }
  // Git reports byte lengths. Decode each blob separately so a multibyte
  // character cannot shift the start of the next response.
  let offset = 0;
  for (const [index, file] of files.entries()) {
    const newline = data.indexOf(10, offset);
    const header = data.toString('utf8', offset, newline);
    offset = newline + 1;
    if (header === `${specs[index]} missing`) continue;
    const match = /^[0-9a-f]+ blob (\d+)$/.exec(header);
    if (!match || newline < 0) throw new Error(`Unexpected git cat-file response for ${file}: ${header}`);
    const end = offset + Number(match[1]);
    if (data[end] !== 10) throw new Error(`Incomplete git cat-file response for ${file}`);
    yield [file, data.toString('utf8', offset, end)];
    offset = end + 1;
  }
}
