import { Octokit } from '@octokit/rest';
import { describe, expect, it } from 'vitest';

import { readMainBranch } from './main-branch.js';

const REPOSITORY = { owner: 'example', name: 'app' };

const github = ({ isProtected = false, rules = { status: 200, body: [] } }) => new Octokit({
  request: {
    fetch: async (url) => {
      const { pathname } = new URL(url);
      if (pathname === '/repos/example/app') return Response.json({ default_branch: 'develop' });
      if (pathname === '/repos/example/app/branches/develop') return Response.json({ protected: isProtected });
      if (pathname === '/repos/example/app/rules/branches/develop') return Response.json(rules.body, { status: rules.status });
      return Response.json({ message: 'Not Found' }, { status: 404 });
    },
  },
  log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
});

describe('the main branch of a repository', () => {
  it.each([
    ['a classic rule protects it', { isProtected: true }, true],
    ['a ruleset protects it', { rules: { status: 200, body: [{ type: 'pull_request' }] } }, true],
    ['nothing protects it', {}, false],
    ['the plan has no rulesets', { rules: { status: 403, body: { message: 'Upgrade to GitHub Pro or make this repository public to enable this feature.' } } }, false],
    ['the rules cannot be read', { rules: { status: 403, body: { message: 'Resource not accessible by personal access token' } } }, null],
  ])('%s', async (_case, answers, isProtected) => {
    expect(await readMainBranch(github(answers), REPOSITORY)).toEqual({ name: 'develop', protected: isProtected });
  });
});
