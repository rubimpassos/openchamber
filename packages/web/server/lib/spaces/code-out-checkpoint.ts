import { line, objectIdPattern, spaceRefPrefix, startRef } from './code-transfer.js';
import type { HostGit } from './code-transfer.js';
import { SpaceError } from './errors.js';
import { IMAGE_ONLY_PATH } from './layout.js';

export const INSIDE_RESULT = 'refs/openchamber/result';
export const SNAPSHOT_SCRIPT = [
  IMAGE_ONLY_PATH,
  'exec 3>&1 >/dev/null;',
  '{',
  'cd "$1" || exit 1;',
  'report=$(git rev-parse --git-path openchamber-unmerged) || exit 1;',
  'git ls-files --unmerged -z | head -c 262144 > "$report";',
  'head=$(git rev-parse --verify --quiet "HEAD^{commit}") || { echo "The repository in the space has no commit at HEAD." >&2; exit 1; };',
  'parent=${5:-$head};',
  'index=$(git rev-parse --git-path index) && copy=$(git rev-parse --git-path openchamber-result-index) || exit 1;',
  'rm -f "$copy";',
  'if [ -e "$index" ]; then cp "$index" "$copy" || exit 1; fi;',
  'GIT_INDEX_FILE="$copy" git -c core.splitIndex=false add --all && tree=$(GIT_INDEX_FILE="$copy" git -c core.splitIndex=false write-tree);',
  'status=$?; rm -f "$copy"; [ "$status" -eq 0 ] || exit 1;',
  'if [ -z "$5" ] && [ "$tree" = "$(git rev-parse "$head^{tree}")" ]; then result=$head;',
  'else result=$(GIT_AUTHOR_NAME="$3" GIT_AUTHOR_EMAIL="$4" GIT_COMMITTER_NAME="$3" GIT_COMMITTER_EMAIL="$4" git commit-tree --no-gpg-sign "$tree" -p "$parent" -m "$2") || exit 1; fi;',
  `git update-ref ${INSIDE_RESULT} "$result" || exit 1;`,
  '} 3>&-;',
  'printf "%s\n" "$result" >&3;',
  'cat "$report" >&3;',
  'rm -f "$report"',
].join(' ');

export interface CheckpointParent {
  readonly start: string;
  readonly parent: string;
}
interface CheckpointContext extends CheckpointParent {
  readonly top: string;
  readonly spaceId: string;
  readonly objectFormat: string;
}
const checkpointRef = (spaceId: string, commit: string) => `${spaceRefPrefix(spaceId)}checkpoints/${commit}`;
export const checkpointParentRef = (capture: CheckpointParent & { readonly spaceId: string }) => capture.parent === capture.start
  ? startRef(capture.spaceId) : checkpointRef(capture.spaceId, capture.parent);
const invalidParent = () => new SpaceError('native_checkpoint_parent_invalid',
  'A checkpoint parent must be the captured start or a previously verified checkpoint of this Space.');

export async function requireCheckpointParent(g: HostGit, capture: CheckpointContext) {
  if (typeof capture.parent !== 'string' || capture.parent.length !== capture.start.length
    || !objectIdPattern(capture.objectFormat).test(capture.parent)) throw invalidParent();
  const start = await g.run(capture.top, ['rev-parse', '--verify', '--quiet', startRef(capture.spaceId)]);
  const parent = await g.run(capture.top, ['rev-parse', '--verify', '--quiet', `${checkpointParentRef(capture)}^{commit}`]);
  if (start.code !== 0 || line(start.stdout) !== capture.start
    || parent.code !== 0 || line(parent.stdout) !== capture.parent) throw invalidParent();
}

export async function requireCheckpointResult(g: HostGit, capture: CheckpointContext & { readonly result: string; readonly quarantine: string }) {
  const raw = await g.output(capture.quarantine, ['--no-replace-objects', 'cat-file', 'commit', capture.result],
    { maxOutputBytes: 4 * 1024 * 1024 });
  const parents = raw.split('\n\n', 1)[0]?.split('\n').filter((header) => header.startsWith('parent ')) ?? [];
  if (capture.result === capture.parent || parents.length !== 1 || parents[0] !== `parent ${capture.parent}`) {
    throw new SpaceError('native_checkpoint_parent_mismatch',
      'The imported checkpoint does not have exactly the verified parent. Nothing was promoted.');
  }
}

export async function rememberCheckpoint(g: HostGit, capture: CheckpointContext & { readonly result: string }) {
  const ref = checkpointRef(capture.spaceId, capture.result);
  const existing = await g.run(capture.top, ['rev-parse', '--verify', '--quiet', ref]);
  const pin = existing.code === 0 ? `verify ${ref} ${capture.result}` : `create ${ref} ${capture.result}`;
  const verifyParent = capture.parent === capture.start ? '' : `verify ${checkpointParentRef(capture)} ${capture.parent}\n`;
  await g.output(capture.top, ['update-ref', '--stdin'], {
    stdin: `verify ${startRef(capture.spaceId)} ${capture.start}\n${verifyParent}${pin}\n`,
  });
}
