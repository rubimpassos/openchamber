import { describe, expect, it } from 'vitest';
import { readMergeOptions } from './merge-options.js';

const settingsAnswer = ({ settings = {}, linear = false, state = 'OPEN' } = {}) => ({ repository: {
  mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true, ...settings,
  pullRequest: { state, baseRef: { branchProtectionRule: linear ? { requiresLinearHistory: true } : null } },
} });
const rulesAnswer = ({ rules = [], queue = false } = {}) => ({ repository: {
  pullRequest: { isMergeQueueEnabled: queue, baseRef: { rules: { nodes: rules } } },
} });

describe('GitHub merge options', () => {
  const read = (settings, rules) => readMergeOptions({ owner: 'acme', repo: 'app', number: 7, octokit: { graphql: async (query) => {
    if (!query.includes('rules(')) return settings;
    if (rules instanceof Error) throw rules;
    return rules;
  } } });

  it('keeps the methods both the settings and the base branch rules allow', async () => {
    expect(await read(settingsAnswer({ settings: { mergeCommitAllowed: false } }),
      rulesAnswer({ rules: [{ type: 'PULL_REQUEST', parameters: { allowedMergeMethods: ['REBASE', 'MERGE'] } }] })))
      .toEqual({ methods: ['rebase'], queue: null });
  });
  it('drops merge commits under a linear-history rule or classic protection', async () => {
    expect((await read(settingsAnswer(), rulesAnswer({ rules: [{ type: 'REQUIRED_LINEAR_HISTORY', parameters: null }] }))).methods).toEqual(['squash', 'rebase']);
    expect((await read(settingsAnswer({ linear: true }), rulesAnswer())).methods).toEqual(['squash', 'rebase']);
  });
  it('reports the base branch queue and its method', async () => {
    expect(await read(settingsAnswer(), rulesAnswer({ queue: true, rules: [{ type: 'MERGE_QUEUE', parameters: { mergeMethod: 'REBASE' } }] })))
      .toEqual({ methods: ['merge', 'squash', 'rebase'], queue: { method: 'rebase' } });
  });
  it('still narrows by the settings when the rules cannot be read', async () => {
    expect(await read(settingsAnswer({ settings: { mergeCommitAllowed: false, squashMergeAllowed: false } }), new Error('Field rules does not exist')))
      .toEqual({ methods: ['rebase'], queue: null });
  });
  it('is null for a closed PR or a number that is no pull request, and refuses a malformed answer', async () => {
    expect(await read(settingsAnswer({ state: 'MERGED' }), rulesAnswer())).toBeNull();
    expect(await read({ repository: { mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true, pullRequest: null } }, rulesAnswer())).toBeNull();
    await expect(read({ repository: { pullRequest: {} } }, rulesAnswer())).rejects.toThrow('invalid merge options');
  });
});
