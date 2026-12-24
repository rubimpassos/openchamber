import type { Octokit } from '@octokit/rest';

import type { CloudRepository } from './checkout.js';

export interface MainBranch {
  name: string;
  protected: boolean | null;
}

const statusOf = (error: Error) => ('status' in error ? error.status : undefined);

export async function readMainBranch(octokit: Octokit, { owner, name }: Pick<CloudRepository, 'owner' | 'name'>): Promise<MainBranch> {
  const repository = await octokit.rest.repos.get({ owner, repo: name });
  const branch = repository.data.default_branch;
  const classic = await octokit.rest.repos.getBranch({ owner, repo: name, branch });
  if (classic.data.protected) return { name: branch, protected: true };
  try {
    const rules = await octokit.request('GET /repos/{owner}/{repo}/rules/branches/{branch}', { owner, repo: name, branch });
    return { name: branch, protected: rules.data.length > 0 };
  } catch (error) {
    if (error instanceof Error && statusOf(error) === 403 && /upgrade/i.test(error.message)) return { name: branch, protected: false };
    return { name: branch, protected: null };
  }
}
