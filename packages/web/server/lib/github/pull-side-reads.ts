import { readMergeBypass } from './merge-bypass.js';
import { readMergeOptions } from './merge-options.js';
import { fetchPullStack } from './pull-stack.js';
import type { PullRequestQuery, ReferenceDetail } from './contracts.js';

type PullSideReads = Pick<NonNullable<ReferenceDetail['pull']>, 'stack' | 'mergeBypass' | 'mergeOptions'>;

export async function readPullSideReads(query: PullRequestQuery): Promise<PullSideReads> {
  const [stack, mergeBypass, mergeOptions] = await Promise.all([
    fetchPullStack(query).catch(() => undefined),
    readMergeBypass(query).catch(() => null),
    readMergeOptions(query).catch(() => null),
  ]);
  const reads: PullSideReads = {};
  if (stack !== undefined) reads.stack = stack;
  if (mergeBypass) reads.mergeBypass = mergeBypass;
  if (mergeOptions) reads.mergeOptions = mergeOptions;
  return reads;
}
