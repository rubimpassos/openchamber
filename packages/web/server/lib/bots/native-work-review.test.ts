import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { digestMutationInput as digest } from '../source-control/mutation-executor.js';
import { createNativeWorkJudgment } from './native-work-judgment.js';
import { NATIVE_REVIEW_OUTPUT_BYTES } from './native-work-review-turn.js';
import { nativeReviewFixture } from './native-work-review.test-support.js';

type Fixture = Awaited<ReturnType<typeof nativeReviewFixture>>;
const fixtures: Fixture[] = [];
afterEach(async () => { await Promise.all(fixtures.splice(0).map((fixture) => fixture.close())); });
async function setup() {
  const fixture = await nativeReviewFixture();
  fixtures.push(fixture);
  return fixture;
}

it('retains an exact independent calculator review and supplies native judgment after reconstruction', async () => {
  // Given a captured backend and the actual judgment owner's calculator context.
  const f = await setup();
  const capture = await f.review.start('calculator-review', f.context);
  f.finish();

  // When native success is admitted through the real judgment source port.
  const judgment = createNativeWorkJudgment({ dataDir: f.dataDir,
    admission: { withCurrent: f.admission.withCurrent, readVerifiedResult: f.review.readVerifiedResult } });
  const receipt = await judgment.admit(f.sessionId, 'calculator-review');
  f.state.offline = true;
  const recovered = await f.build().readVerifiedResult('calculator-review', f.context);

  // Then the exact source survives without a new inference or a native history read.
  expect(receipt.source).toEqual({ reviewId: 'calculator-review', sessionId: capture.capture.sessionId, messageId: 'msg_assistant12345678' });
  expect(receipt.requiresAnswer).toBe(false);
  expect(recovered).toEqual({ source: receipt.source, contextDigest: digest(f.context), output: f.state.output });
  expect(f.state.permittedAtInference).toEqual([]);
  expect(f.state.sent).toBe(1);
  const retained = await f.build().read('calculator-review');
  expect(retained).toMatchObject({ capture: {
    rootSessionId: f.sessionId, context: f.context, contextDigest: digest(f.context),
    afterIdleId: null, promptId: capture.capture.promptId, backend: f.backend.capture,
  }, dispatch: { status: 'completed', result: { idleId: 'msg_idle12345678', messageId: 'msg_assistant12345678', output: f.state.output } } });
  expect(capture.capture.sessionId).not.toBe(f.sessionId);
});

type TurnCase = { readonly name: string; readonly change: (f: Fixture) => void; readonly code: string };
const turnCases: readonly TurnCase[] = [
  { name: 'failed native outcome', change: (f) => { f.state.records[0] = { id: 'msg_idle12345678', type: 'idle', outcome: 'failed', time: { created: 3 } }; }, code: 'BOT_NATIVE_REVIEW_INCOMPLETE' },
  { name: 'interrupted native outcome', change: (f) => { f.state.records[0] = { id: 'msg_idle12345678', type: 'idle', outcome: 'interrupted', time: { created: 3 } }; }, code: 'BOT_NATIVE_REVIEW_INCOMPLETE' },
  { name: 'model-written completion without native idle', change: (f) => { f.state.records.shift(); }, code: 'BOT_NATIVE_REVIEW_MIXED_TURN' },
  { name: 'busy reviewer', change: (f) => { f.state.busy = true; }, code: 'BOT_NATIVE_REVIEW_INCOMPLETE' },
  { name: 'foreign synthetic input', change: (f) => { f.state.records.splice(2, 0, { id: 'msg_foreign12345678', type: 'synthetic' }); }, code: 'BOT_NATIVE_REVIEW_MIXED_TURN' },
  { name: 'foreign user input', change: (f) => { f.state.records.splice(2, 0, { id: 'msg_foreign12345678', type: 'user', text: 'Another task' }); }, code: 'BOT_NATIVE_REVIEW_MIXED_TURN' },
  { name: 'second idle boundary', change: (f) => { f.state.records.splice(2, 0, { id: 'msg_idleother12345678', type: 'idle', outcome: 'succeeded' }); }, code: 'BOT_NATIVE_REVIEW_MIXED_TURN' },
  { name: 'model switch during the review', change: (f) => {
    f.state.records.splice(2, 0, { id: 'msg_switched12345678', type: 'model-switched', model: { providerID: 'other', id: 'other' } });
  }, code: 'BOT_NATIVE_REVIEW_MIXED_TURN' },
  { name: 'agent switch during the review', change: (f) => {
    f.state.records.splice(2, 0, { id: 'msg_switched12345678', type: 'agent-switched', agent: 'other' });
  }, code: 'BOT_NATIVE_REVIEW_MIXED_TURN' },
  { name: 'assistant from another model', change: (f) => {
    const reply = z.object({ id: z.string(), type: z.string(), time: z.json(), content: z.json(), finish: z.string(), agent: z.string() }).parse(f.state.records[1]);
    f.state.records[1] = { ...reply, model: { providerID: 'other', id: 'other' } };
  }, code: 'BOT_NATIVE_REVIEW_SELECTION_CHANGED' },
  { name: 'older execution before the captured prompt', change: (f) => { f.state.records.push({ id: 'msg_older12345678', type: 'user', text: 'Earlier review' }); }, code: 'BOT_NATIVE_REVIEW_MIXED_TURN' },
  { name: 'missing prompt in bounded history', change: (f) => { f.state.records.pop(); }, code: 'BOT_NATIVE_REVIEW_INCOMPLETE' },
  { name: 'same prompt identity with different context', change: (f) => {
    const saved = z.object({ id: z.string() }).parse(f.state.records.at(-1));
    f.state.records[f.state.records.length - 1] = { id: saved.id, type: 'user', text: 'Different calculator' };
  }, code: 'BOT_NATIVE_REVIEW_CONTEXT_MISMATCH' },
  { name: 'duplicate result identity', change: (f) => {
    f.state.records.splice(2, 0, { id: 'msg_assistant12345678', type: 'assistant' });
  }, code: 'BOT_NATIVE_REVIEW_MIXED_TURN' },
];
it.each(turnCases)('refuses $name without retaining a completed review', async ({ change, code }: TurnCase) => {
  // Given an acknowledged ordinary calculator review with an invalid native turn.
  const f = await setup();
  await f.review.start('calculator-review', f.context);
  f.finish();
  change(f);

  // When a source consumer asks for the completed result.
  await expect(f.review.readVerifiedResult('calculator-review', f.context)).rejects.toMatchObject({ code });

  // Then reconstruction still exposes only the acknowledged dispatch.
  expect((await f.build().read('calculator-review')).dispatch.status).toBe('ready');
});

const acknowledgements = ['lost', 'missing', 'different'] as const;
it.each(acknowledgements)('never resends or admits an uncertain %s acknowledgement', async (acknowledgement: typeof acknowledgements[number]) => {
  // Given native prompt admission whose exact acknowledgement cannot be confirmed.
  const f = await setup();
  f.state.acknowledgement = acknowledgement;
  await expect(f.review.start('calculator-review', f.context)).rejects.toThrow();
  f.finish();

  // When a reconstructed owner receives the same start and a result read.
  const restarted = f.build();
  expect((await restarted.start('calculator-review', f.context)).dispatch.status).toBe('unknown');
  await expect(restarted.readVerifiedResult('calculator-review', f.context)).rejects.toMatchObject({ code: 'BOT_NATIVE_REVIEW_DISPATCH_UNKNOWN' });

  // Then a genuine native success does not launder an unknown dispatch into evidence.
  expect(f.state.created).toBe(1);
  expect(f.state.sent).toBe(1);
});

type AuthorityCase = { readonly name: string; readonly change: (f: Fixture) => void; readonly code: string };
const authorityCases: readonly AuthorityCase[] = [
  { name: 'a correction auxiliary presented as the reviewer', change: (f) => {
    f.state.assigned = { ...f.current.work, sessionId: f.state.session?.id ?? 'missing', role: 'auxiliary' };
  }, code: 'BOT_NATIVE_REVIEW_SOURCE_MISMATCH' },
  { name: 'a changed root binding', change: (f) => { f.current.work.directory = '/other'; }, code: 'BOT_NATIVE_REVIEW_SOURCE_MISMATCH' },
  { name: 'lost current access', change: (f) => { f.state.admitted = false; }, code: 'BOT_PROJECT_ACCESS_REQUIRED' },
  { name: 'changed reviewer permissions', change: (f) => {
    f.state.session?.permissions.push({ action: 'shell', resource: '*', effect: 'allow' });
  }, code: 'BOT_NATIVE_REVIEW_PERMISSIONS_CHANGED' },
  { name: 'changed native model selection', change: (f) => {
    if (f.state.session) f.state.session.model = { providerID: 'other', id: 'other' };
  }, code: 'BOT_NATIVE_REVIEW_SELECTION_CHANGED' },
  { name: 'changed native agent selection', change: (f) => {
    if (f.state.session) f.state.session.agent = 'other';
  }, code: 'BOT_NATIVE_REVIEW_SELECTION_CHANGED' },
];
it.each(authorityCases)('refuses $name before completing the receipt', async ({ change, code }: AuthorityCase) => {
  const f = await setup();
  await f.review.start('calculator-review', f.context);
  f.finish();
  change(f);

  await expect(f.review.readVerifiedResult('calculator-review', f.context)).rejects.toMatchObject({ code });

  expect((await f.review.read('calculator-review')).dispatch.status).toBe('ready');
});

it('refuses backend and context substitution without using a host transport', async () => {
  const f = await setup();
  await f.review.start('calculator-review', f.context);
  f.finish();
  const changedBackend = f.build({ ...f.backend, capture: { ...f.backend.capture, id: 'other-backend' } });

  await expect(changedBackend.readVerifiedResult('calculator-review', f.context)).rejects.toMatchObject({ code: 'BOT_NATIVE_REVIEW_CONTEXT_MISMATCH' });
  await expect(f.review.readVerifiedResult('calculator-review', { ...f.context, policyFingerprint: 'f'.repeat(64) }))
    .rejects.toMatchObject({ code: 'BOT_NATIVE_REVIEW_CONTEXT_MISMATCH' });
  f.state.offline = true;
  await expect(f.review.readVerifiedResult('calculator-review', f.context)).rejects.toThrow();

  expect((await f.review.read('calculator-review')).dispatch.status).toBe('ready');
});

it('detaches the reviewed context before asynchronous dispatch', async () => {
  const f = await setup();
  const supplied = structuredClone(f.context);

  const started = f.review.start('calculator-review', supplied);
  Object.assign(supplied, { policyFingerprint: 'f'.repeat(64) });
  await started;
  f.finish();
  const result = await f.review.readVerifiedResult('calculator-review', f.context);

  expect(result.contextDigest).toBe(digest(f.context));
  expect((await f.review.read('calculator-review')).capture.context).toEqual(f.context);
});

it('keeps earlier evidence when a new capture cannot be persisted', async () => {
  const f = await setup();
  await f.review.start('calculator-review', f.context);
  f.finish();
  const completed = await f.review.readVerifiedResult('calculator-review', f.context);
  const rename = fs.rename.bind(fs);
  const failedTarget = path.join(f.dataDir, 'bots/native-work-review', `${digest({ reviewId: 'second-review' })}.json`);
  const failWrite = vi.spyOn(fs, 'rename').mockImplementation(async (...[from, to]: Parameters<typeof fs.rename>) => {
    if (to === failedTarget) throw new Error('Controlled receipt rename failure');
    return rename(from, to);
  });

  try {
    await expect(f.review.start('second-review', f.context)).rejects.toThrow('Controlled receipt rename failure');
  } finally {
    failWrite.mockRestore();
  }

  expect(f.state.sent).toBe(1);
  expect(await f.build().readVerifiedResult('calculator-review', f.context)).toEqual(completed);
});

it('preserves ready dispatch after a failed completion write and collects it without resending', async () => {
  const f = await setup();
  await f.review.start('calculator-review', f.context);
  f.finish();
  const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('Controlled completion write failure'));

  try {
    await expect(f.review.readVerifiedResult('calculator-review', f.context)).rejects.toThrow('Controlled completion write failure');
  } finally {
    rename.mockRestore();
  }

  expect((await f.build().read('calculator-review')).dispatch.status).toBe('ready');
  expect(await f.build().readVerifiedResult('calculator-review', f.context)).toMatchObject({
    source: { messageId: 'msg_assistant12345678' }, output: f.state.output,
  });
  expect(f.state.sent).toBe(1);
});

const malformedReplies: readonly { readonly name: string; readonly output: string }[] = [
  { name: 'empty', output: ' \n' },
  { name: 'oversized UTF-8', output: '\u00e9'.repeat(NATIVE_REVIEW_OUTPUT_BYTES / 2 + 1) },
];
it.each(malformedReplies)('refuses $name output without truncating it into evidence', async ({ output }: typeof malformedReplies[number]) => {
  const f = await setup();
  await f.review.start('calculator-review', f.context);
  f.state.output = output;
  f.finish();

  await expect(f.review.readVerifiedResult('calculator-review', f.context)).rejects.toMatchObject({ code: 'BOT_NATIVE_REVIEW_OUTPUT_INVALID' });

  expect((await f.review.read('calculator-review')).dispatch.status).toBe('ready');
});
