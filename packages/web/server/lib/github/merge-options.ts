import { z } from 'zod';
import { invalidProviderPayload } from './mappers.js';
import type { PullRequestQuery } from './contracts.js';

const METHODS = ['merge', 'squash', 'rebase'] as const;
const lowerMethod = z.enum(['MERGE', 'SQUASH', 'REBASE']).transform((value) => value.toLowerCase());

const settingsSchema = z.object({
  repository: z.object({
    mergeCommitAllowed: z.boolean(),
    squashMergeAllowed: z.boolean(),
    rebaseMergeAllowed: z.boolean(),
    pullRequest: z.object({
      state: z.string(),
      baseRef: z.object({ branchProtectionRule: z.object({ requiresLinearHistory: z.boolean() }).nullable() }).nullable(),
    }).nullable(),
  }).nullable(),
});

const rulesSchema = z.object({
  repository: z.object({
    pullRequest: z.object({
      isMergeQueueEnabled: z.boolean(),
      baseRef: z.object({
        rules: z.object({
          nodes: z.array(z.object({
            type: z.string(),
            parameters: z.object({
              allowedMergeMethods: z.array(lowerMethod).nullish(),
              mergeMethod: lowerMethod.nullish(),
            }).nullish(),
          }).nullable()),
        }).nullable(),
      }).nullable(),
    }).nullable(),
  }).nullable(),
});

/**
 * How the repository lets an open PR land: the methods the repository settings
 * and the base branch's protection and rulesets all allow (linear history
 * drops merge commits), and the base branch's merge queue with the method it
 * merges with. Null for an issue, an unknown number or a PR that is not open.
 *
 * The settings and the rulesets are two reads: a host or token that cannot
 * answer the newer rules still narrows the methods by the settings, and then
 * says nothing about a queue.
 */
export async function readMergeOptions({ octokit, ...query }: PullRequestQuery) {
  const [settingsData, rulesData] = await Promise.all([
    octokit.graphql(`query MergeSettings($owner: String!, $repo: String!, $number: Int!) {
      repository(owner: $owner, name: $repo) {
        mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
        pullRequest(number: $number) { state baseRef { branchProtectionRule { requiresLinearHistory } } }
      }
    }`, query),
    octokit.graphql(`query MergeRules($owner: String!, $repo: String!, $number: Int!) {
      repository(owner: $owner, name: $repo) {
        pullRequest(number: $number) {
          isMergeQueueEnabled
          baseRef {
            rules(first: 100) {
              nodes {
                type
                parameters {
                  ... on PullRequestParameters { allowedMergeMethods }
                  ... on MergeQueueParameters { mergeMethod }
                }
              }
            }
          }
        }
      }
    }`, query).catch(() => null),
  ]);
  const settings = settingsSchema.safeParse(settingsData);
  if (!settings.success) throw invalidProviderPayload('GitHub returned invalid merge options');
  const repository = settings.data.repository;
  const pull = repository?.pullRequest;
  if (!repository || pull?.state !== 'OPEN') return null;
  const rulesPull = rulesData === null ? null : rulesSchema.safeParse(rulesData).data?.repository?.pullRequest ?? null;
  const rules = (rulesPull?.baseRef?.rules?.nodes ?? []).filter((rule) => rule !== null);
  const linear = pull.baseRef?.branchProtectionRule?.requiresLinearHistory === true
    || rules.some((rule) => rule.type === 'REQUIRED_LINEAR_HISTORY');
  const allowedByRepository = {
    merge: repository.mergeCommitAllowed && !linear, squash: repository.squashMergeAllowed, rebase: repository.rebaseMergeAllowed,
  };
  const methods = METHODS.filter((method) => allowedByRepository[method]
    && rules.every((rule) => rule.type !== 'PULL_REQUEST' || !rule.parameters?.allowedMergeMethods
      || rule.parameters.allowedMergeMethods.includes(method)));
  const queueRule = rules.find((rule) => rule.type === 'MERGE_QUEUE');
  return {
    methods,
    queue: rulesPull?.isMergeQueueEnabled || queueRule ? { method: queueRule?.parameters?.mergeMethod ?? null } : null,
  };
}

export type MergeOptions = NonNullable<Awaited<ReturnType<typeof readMergeOptions>>>;
