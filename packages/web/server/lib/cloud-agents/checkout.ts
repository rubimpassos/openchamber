import type { runGitCommand } from '../git/service.js';
import { normalizeRepositoryUrl } from '../projects/repository-identity.js';
import { CloudAgentError } from './contracts.js';

const REMOTE_TIMEOUT_MS = 5 * 60_000;
const LOOKUP_TIMEOUT_MS = 30_000;
const SHOWN_FILES = 8;
const GITHUB_REPOSITORY = /^github\.com\/([\w.-]+)\/([\w.-]+)$/;
const RUN_BRANCH = /^claude\/oc-[0-9a-f]{8}$/;

type Git = typeof runGitCommand;

export interface CloudRepository {
  identity: string;
  owner: string;
  name: string;
}

export interface RunBranch {
  gitDirectory: string;
  branch: string;
  commit: string;
}

export interface CloudCheckout extends RunBranch {
  repository: CloudRepository;
  pushed: boolean;
}

export const runBranchOf = (id: string) => `claude/oc-${id}`;

const invalid = (message: string) => new CloudAgentError(message, 400, 'invalid');
const reasonOf = (result: Awaited<ReturnType<Git>>) => (result.stderr.trim() || result.message || 'git failed').slice(-600);

export function createCheckouts({ git }: { git: Git }) {
  const read = async (directory: string, args: string[]) => {
    const result = await git(directory, args, { local: true, timeoutMs: 30_000 });
    return result.success ? result.stdout.trim() : null;
  };

  const repositoryOf = async (directory: string): Promise<CloudRepository | null> => {
    const url = await read(directory, ['remote', 'get-url', 'origin']);
    const identity = url ? normalizeRepositoryUrl(url) : null;
    const [, owner, name] = GITHUB_REPOSITORY.exec(identity ?? '') ?? [];
    return identity && owner && name ? { identity, owner, name } : null;
  };

  const requireRepository = async (directory: string) => {
    const repository = await repositoryOf(directory);
    if (!repository) throw invalid('Claude Code cloud clones from GitHub, and this folder has no origin on github.com');
    return repository;
  };

  const requireCommitted = async (directory: string) => {
    const status = await read(directory, ['status', '--porcelain']);
    if (status === null) throw invalid('The state of this folder could not be read with git');
    const files = status.split('\n').filter(Boolean).map((line) => line.trim().replace(/^\S+\s+/, ''));
    if (files.length === 0) return;
    const shown = files.slice(0, SHOWN_FILES).join(', ');
    const rest = files.length > SHOWN_FILES ? ` and ${files.length - SHOWN_FILES} more` : '';
    throw new CloudAgentError(`The cloud gets commits only, and these files are not committed: ${shown}${rest}. Commit what the task needs, or pass allowUncommitted: true if it needs none of them`, 409, 'invalid');
  };

  const prepare = async (directory: string, branch: string, allowUncommitted: boolean): Promise<CloudCheckout> => {
    const repository = await requireRepository(directory);
    if (!allowUncommitted) await requireCommitted(directory);
    const commit = await read(directory, ['rev-parse', '--verify', 'HEAD']);
    if (!commit) throw invalid('This folder has no commit yet');
    const gitDirectory = await read(directory, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    if (!gitDirectory) throw invalid('The state of this folder could not be read with git');
    const run = { repository, commit, gitDirectory, branch };
    const holders = await read(directory, ['for-each-ref', '--contains', commit, '--format=%(refname:lstrip=3)', 'refs/remotes/origin']);
    if (holders?.split('\n').some((holder) => holder && !RUN_BRANCH.test(holder))) return { ...run, pushed: false };
    const pushed = await git(directory, ['push', '--no-follow-tags', '--no-recurse-submodules', 'origin', `${commit}:refs/heads/${branch}`], { timeoutMs: REMOTE_TIMEOUT_MS });
    if (!pushed.success) throw new CloudAgentError(`These commits are not on GitHub yet, and sending them to the branch ${branch} failed: ${reasonOf(pushed)}`, 502, 'refused');
    return { ...run, pushed: true };
  };

  const tipOf = async ({ gitDirectory, branch }: RunBranch) => {
    const listed = await git(gitDirectory, ['ls-remote', '--heads', 'origin', `refs/heads/${branch}`], { timeoutMs: LOOKUP_TIMEOUT_MS });
    if (!listed.success) throw new CloudAgentError(`The branch ${branch} could not be looked up on GitHub: ${reasonOf(listed)}`, 502, 'refused');
    return /^([0-9a-f]{40,64})\s/.exec(listed.stdout)?.[1] ?? null;
  };

  const removeUnusedBranch = async (run: RunBranch) => {
    const { gitDirectory, branch, commit } = run;
    if (!RUN_BRANCH.test(branch)) throw invalid(`${branch} is not a branch OpenChamber made for a cloud run`);
    const removed = await git(gitDirectory, ['push', '--no-verify', `--force-with-lease=refs/heads/${branch}:${commit}`, 'origin', `:refs/heads/${branch}`], { timeoutMs: REMOTE_TIMEOUT_MS });
    if (!removed.success && await tipOf(run) === commit) throw new CloudAgentError(`The branch ${branch} could not be deleted on GitHub: ${reasonOf(removed)}`, 502, 'refused');
  };

  return { repositoryOf, requireRepository, prepare, tipOf, removeUnusedBranch };
}

export type Checkouts = ReturnType<typeof createCheckouts>;
