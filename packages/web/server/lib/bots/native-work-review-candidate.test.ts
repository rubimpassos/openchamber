import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { digestMutationInput as digest } from '../source-control/mutation-executor.js';
import { createNativeWorkReview } from './native-work-review.js';
import { NATIVE_REVIEW_DIFF_BYTES } from './native-work-review-candidate.js';
import type { NativeWorkReviewCandidateSource } from './native-work-review-candidate.js';
import { nativeReviewFixture } from './native-work-review.test-support.js';
import { parseBotStageOutput } from './prompts.js';
import type { createNativeWorkCorrection } from './native-work-correction.js';

type Fixture = Awaited<ReturnType<typeof nativeReviewFixture>>;
const fixtures: Fixture[] = [];
afterEach(async () => { await Promise.all(fixtures.splice(0).map((fixture) => fixture.close())); });

async function setup() {
  const f = await nativeReviewFixture();
  fixtures.push(f);
  return f;
}
type Candidate = Awaited<ReturnType<NativeWorkReviewCandidateSource['read']>>;
type CandidateCase = { readonly name: string; readonly change: (candidate: Candidate) => Candidate };
const candidateCases: readonly CandidateCase[] = [
  { name: 'diff', change: (candidate) => ({ ...candidate, snapshot: { ...candidate.snapshot, diff: 'A different calculator change' } }) },
  { name: 'head', change: (candidate) => ({ ...candidate, snapshot: { ...candidate.snapshot, headSha: 'd'.repeat(40) } }) },
  { name: 'base', change: (candidate) => ({ ...candidate, snapshot: { ...candidate.snapshot, baseSha: 'd'.repeat(40) } }) },
  { name: 'result commit', change: (candidate) => ({ ...candidate, resultSha: 'd'.repeat(40) }) },
  { name: 'source association', change: (candidate) => ({ ...candidate, association: { ...candidate.association, spaceId: '123456abcdef' } }) },
];
it.each(candidateCases)('refuses a sealed $name that differs from the retained candidate before native creation', async ({ change }: CandidateCase) => {
  const f = await setup();
  const candidateSource: NativeWorkReviewCandidateSource = { ...f.candidateSource, read: async (request) => change(await f.candidateSource.read(request)) };
  const review = createNativeWorkReview({ dataDir: f.dataDir, backend: f.backend, candidateSource });

  await expect(review.start('sealed-review', f.context)).rejects.toMatchObject({ code: 'BOT_NATIVE_REVIEW_CANDIDATE_MISMATCH' });

  expect(f.state.created).toBe(0);
});

it('reviews the sealed calculator diff after the execution workdir changes', async () => {
  expectTypeOf<ReturnType<typeof createNativeWorkCorrection>['readSealedCandidate']>()
    .toExtend<NativeWorkReviewCandidateSource['read']>();
  const f = await setup();
  const started = await f.review.start('sealed-review', f.context);
  f.state.mutableCalculator = 'export function add(a, b) { return a - b; }';
  f.finish();

  const source = await f.review.readVerifiedResult('sealed-review', f.context);
  f.state.offline = true;
  const reconstructed = await f.build().readVerifiedResult('sealed-review', f.context);

  expect(parseBotStageOutput('judge', source.output).reason).toBe('The sealed calculator adds its operands.');
  expect(reconstructed).toEqual(source);
  expect(f.state.permittedAtInference).toEqual([]);
  expect(started.capture.candidateView).toEqual({
    kind: 'host-diff', sourceId: 'checked-calculator', baseSha: f.context.candidate.snapshot.baseSha,
    headSha: f.context.candidate.snapshot.headSha, snapshotDigest: digest(f.context.candidate.snapshot),
  });
  expect(started.capture.backend.directory).toBe(f.context.candidate.execution.directory);
});

it('refuses a changed sealed diff when collecting an acknowledged native success', async () => {
  const f = await setup();
  await f.review.start('sealed-review', f.context);
  f.finish();
  const candidate = await f.candidateSource.read(f.sealedKey);
  await f.sealed.write(f.sealedKey, { ...candidate, snapshot: { ...candidate.snapshot, diff: 'Different retained evidence' } });

  await expect(f.review.readVerifiedResult('sealed-review', f.context)).rejects.toMatchObject({ code: 'BOT_NATIVE_REVIEW_CANDIDATE_MISMATCH' });

  expect((await f.build().read('sealed-review')).dispatch.status).toBe('ready');
  expect(f.state.sent).toBe(1);
});

it('preserves the pending review when the independent sealed source is unavailable', async () => {
  const f = await setup();
  await f.review.start('sealed-review', f.context);
  f.finish();
  await fs.rm(path.join(f.dataDir, 'bots/controlled-sealed-calculator', `${digest(f.sealedKey)}.json`));

  await expect(f.review.readVerifiedResult('sealed-review', f.context)).rejects.toMatchObject({ code: 'BOT_NATIVE_REVIEW_CANDIDATE_REQUIRED' });

  expect((await f.review.read('sealed-review')).dispatch.status).toBe('ready');
  expect(f.state.sent).toBe(1);
});

it('rejects an oversized exact diff instead of truncating the candidate', async () => {
  const f = await setup();
  const diff = '\u00e9'.repeat(NATIVE_REVIEW_DIFF_BYTES / 2 + 1);
  f.current.candidate.snapshot.diff = diff;
  const context = await f.owner.context(f.sessionId);
  await f.sealed.write(f.sealedKey, { resultSha: context.candidate.resultSha,
    association: context.candidate.association, snapshot: context.candidate.snapshot });

  await expect(f.review.start('sealed-review', context)).rejects.toMatchObject({ code: 'BOT_NATIVE_REVIEW_DIFF_TOO_LARGE' });

  expect(f.state.sent).toBe(0);
});

const toolCases: readonly { readonly name: string; readonly record: z.output<ReturnType<typeof z.json>>; readonly code: string }[] = [
  { name: 'assistant tool use', record: { id: 'msg_readattempt123456', type: 'assistant',
    content: [{ type: 'tool', tool: 'read', input: { path: 'src/calculator.ts' } }] }, code: 'BOT_NATIVE_REVIEW_TOOLS_UNAVAILABLE' },
  { name: 'native shell output', record: { id: 'msg_shell12345678', type: 'shell' }, code: 'BOT_NATIVE_REVIEW_MIXED_TURN' },
];
it.each(toolCases)('refuses $name in the tools-disabled diff review', async ({ record, code }: typeof toolCases[number]) => {
  const f = await setup();
  await f.review.start('sealed-review', f.context);
  f.finish();
  f.state.records.splice(2, 0, record);

  await expect(f.review.readVerifiedResult('sealed-review', f.context)).rejects.toMatchObject({ code });

  expect((await f.review.read('sealed-review')).dispatch.status).toBe('ready');
});

it('does not promote older review evidence without a sealed-source capture', async () => {
  const f = await setup();
  const saved = await f.review.start('sealed-review', f.context);
  const { candidateView: _candidateView, ...legacyCapture } = saved.capture;
  const file = path.join(f.dataDir, 'bots/native-work-review', `${digest({ reviewId: 'sealed-review' })}.json`);
  const legacy = JSON.stringify({ ...saved, version: 1, capture: legacyCapture });
  await fs.writeFile(file, legacy);

  await expect(f.build().readVerifiedResult('sealed-review', f.context)).rejects.toBeInstanceOf(z.ZodError);

  expect(await fs.readFile(file, 'utf8')).toBe(legacy);
  expect(f.state.sent).toBe(1);
});
