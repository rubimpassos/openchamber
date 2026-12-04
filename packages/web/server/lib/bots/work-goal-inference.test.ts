import fs from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import { fixture, target } from './work-goal-inference.test-support.js';
import { botInputDigest } from './effect-owner.js';
import { createBotWorkGoalAuthority } from './work-goal-authority.js';
import { createBotWorkGoalInference } from './work-goal-inference.js';
import type { BotWorkGoalAttempt } from './work-goal-authority.js';
import { SmallModelAdmissionRefusedError } from '../small-model/index.js';
import { buildSmallModelAuditPrompt, decideProgress, readSmallModelAnswers } from '../session-goal/audit.js';
import { createSessionGoal } from '../session-goal/create.js';

it('records the exact normalized request and stable receipt through the captured SDK', async () => {
  const { state, goal, authorityOptions, inference } = await fixture();
  const attempt: BotWorkGoalAttempt = {
    goal, kind: 'audit', attemptId: botInputDigest({ requestId: 'request', attempt: 0 }),
    providerID: 'granted', modelID: 'flash',
    inputDigest: botInputDigest({
      target, goal, kind: 'audit', requestId: 'request', prompt: 'rules\n\naudit',
      providerID: 'granted', modelID: 'flash', variant: 'high', source: 'request',
      sessionID: target.sessionId, directory: target.capture.directory,
      attempt: 0, catalogAttempt: 0, structuredOutputAttempt: 0,
    }),
  };

  await inference().generateSmallModelText({
    prompt: ' audit ', system: ' rules ', model: 'granted/flash', variant: 'high', directory: '/host',
  });

  expect(state.requests).toEqual([{
    prompt: 'rules\n\naudit', model: { id: 'flash', providerID: 'granted', variant: 'high' },
    directory: encodeURIComponent(target.capture.directory),
  }]);
  expect(await createBotWorkGoalAuthority(authorityOptions).claim(target, attempt))
    .toEqual({ kind: 'settled', outcome: { kind: 'submitted', receipt: { id: attempt.attemptId } } });
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

it('admits and settles every structured retry before using the existing audit decision', async () => {
  const { state, authority, inference } = await fixture();
  state.replies = [{ kind: 'text', text: 'No result' }, {
    kind: 'text', text: '{"all_done":true,"remaining":false,"needs_user":false}',
  }];
  const prompt = buildSmallModelAuditPrompt({ objective: 'Finish the calculator', answer: 'The calculator passes its checks.' });

  const result = await inference().generateSmallModelText({ prompt, responseSchema: {}, preferredProviderID: 'granted' });

  const scores = readSmallModelAnswers(result.text);
  expect(scores && decideProgress(scores)).toBe('complete');
  expect(state.admissions.map(({ attemptId, kind }) => ({ attemptId, kind }))).toEqual([0, 1].map((attempt) => ({
    attemptId: botInputDigest({ requestId: 'request', attempt }), kind: 'audit',
  })));
  for (const attempt of state.admissions) {
    expect(await authority.claim(target, attempt))
      .toEqual({ kind: 'settled', outcome: { kind: 'submitted', receipt: { id: attempt.attemptId } } });
  }
  expect(state.requests).toHaveLength(2);
});

const inferenceKinds = ['fitting', 'audit-fallback'] as const;
it.each(inferenceKinds)('retains the caller-owned %s kind without another inference loop', async (kind: typeof inferenceKinds[number]) => {
  const { state, inference } = await fixture();

  const result = await inference('request', kind).generateSmallModelText({ prompt: 'Fit completion criteria' });

  expect(result.text).toBe('criteria');
  expect(state.admissions.map((attempt) => attempt.kind)).toEqual([kind]);
});

const selectionFields = ['provider', 'model'] as const;
it.each(selectionFields)('refuses an out-of-grant %s selection before effect', async (selection: typeof selectionFields[number]) => {
  const { state, inference } = await fixture();
  switch (selection) {
    case 'provider': state.settings = { smallModelUseDefault: false, smallModelOverride: 'other/flash' }; break;
    case 'model': state.grantedModel = 'another-model'; break;
    default: selection satisfies never;
  }

  await expect(inference().generateSmallModelText({ prompt: 'Audit', preferredProviderID: 'granted' }))
    .rejects.toBeInstanceOf(SmallModelAdmissionRefusedError);

  expect(state.requests).toEqual([]);
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

const currentChanges = ['session', 'target', 'goal', 'access'] as const;
it.each(currentChanges)('refuses changed current %s before effect', async (change: typeof currentChanges[number]) => {
  const { state, goal, inference } = await fixture();
  const backend = inference();
  let sessionID = target.sessionId;
  switch (change) {
    case 'session': sessionID = 'ses_other'; break;
    case 'target': state.current = { goal, target: { ...target, capture: { ...target.capture, projectId: 'other' } } }; break;
    case 'goal': state.current = { target, goal: { ...goal, generation: 2 } }; break;
    case 'access': state.allowed = false; break;
    default: change satisfies never;
  }

  await expect(backend.generateSmallModelText({ prompt: 'Audit', sessionID }))
    .rejects.toBeInstanceOf(SmallModelAdmissionRefusedError);

  expect(state.requests).toEqual([]);
});

const retryChanges = ['access', 'model'] as const;
it.each(retryChanges)('rechecks current %s admission on a retry after a returned generation', async (change: typeof retryChanges[number]) => {
  const { state, inference } = await fixture();
  state.replies = [{ kind: 'text', text: 'Not JSON' }];
  state.onRequest = () => {
    switch (change) {
      case 'access': state.allowed = false; break;
      case 'model': state.grantedModel = 'another-model'; break;
      default: change satisfies never;
    }
  };

  await expect(inference().generateSmallModelText({ prompt: 'Audit', responseSchema: {} }))
    .rejects.toBeInstanceOf(SmallModelAdmissionRefusedError);

  expect(state.requests).toHaveLength(1);
  expect(state.admissions).toHaveLength(change === 'access' ? 1 : 2);
});

it('propagates fitting authority refusal through existing goal preparation before fallback or activation', async () => {
  const { state, inference } = await fixture();
  state.allowed = false;
  const writeObjective = vi.fn(async () => ({ content: 'unexpected fallback' }));
  const persistSessionGoal = vi.fn();

  await expect(createSessionGoal({
    sessionID: target.sessionId, directory: target.capture.directory, objective: 'Finish the calculator. '.repeat(300),
  }, { generateSmallModelText: inference('fitting', 'fitting').generateSmallModelText, writeObjective, persistSessionGoal }))
    .rejects.toBeInstanceOf(SmallModelAdmissionRefusedError);

  expect(writeObjective).not.toHaveBeenCalled();
  expect(persistSessionGoal).not.toHaveBeenCalled();
  expect(state.requests).toEqual([]);
});

const retainedReceipts = ['pending', 'settled'] as const;
it.each(retainedReceipts)('cannot execute a retained %s receipt after reconstruction', async (retained: typeof retainedReceipts[number]) => {
  const { state, goal, authorityOptions, backend, inference } = await fixture();
  switch (retained) {
    case 'pending':
      state.afterClaim = async () => { throw new Error('Owner interrupted after durable claim'); };
      await expect(inference().generateSmallModelText({ prompt: 'Audit' }))
        .rejects.toMatchObject({ cause: { message: 'Owner interrupted after durable claim' } });
      break;
    case 'settled': await inference().generateSmallModelText({ prompt: 'Audit' }); break;
    default: retained satisfies never;
  }
  const reconstructed = createBotWorkGoalInference({
    operation: { target, goal, requestId: 'request', kind: 'audit' },
    authority: createBotWorkGoalAuthority(authorityOptions), backend,
    readCurrent: async () => ({ target, goal }),
  });

  await expect(reconstructed.generateSmallModelText({ prompt: 'Audit' }))
    .rejects.toMatchObject({ cause: { code: 'BOT_WORK_GOAL_INFERENCE_REPLAY' } });

  expect(state.requests).toHaveLength(retained === 'pending' ? 0 : 1);
});

it('settles local cancellation as known-unsent and permits only a separately admitted request', async () => {
  const { state, authority, inference } = await fixture();
  const controller = new AbortController();
  state.afterClaim = async () => { controller.abort(); };
  await expect(inference().generateSmallModelText({ prompt: 'Audit', signal: controller.signal })).rejects.toThrow();
  const [attempt] = state.admissions;
  expect(attempt && await authority.claim(target, attempt)).toMatchObject({
    kind: 'settled', outcome: { kind: 'known-unsent', code: 'BOT_WORK_GOAL_INFERENCE_CANCELLED' },
  });
  state.afterClaim = async () => {};

  await expect(inference().generateSmallModelText({ prompt: 'Audit' })).rejects.toBeInstanceOf(SmallModelAdmissionRefusedError);
  await inference('fresh-request').generateSmallModelText({ prompt: 'Audit' });

  expect(state.requests).toHaveLength(1);
});

it('certifies refusal after a durable claim as known-unsent without dispatch', async () => {
  const { state, authority, inference } = await fixture();
  state.afterClaim = async () => { state.active = false; };

  await expect(inference().generateSmallModelText({ prompt: 'Audit' })).rejects.toBeInstanceOf(SmallModelAdmissionRefusedError);

  const [attempt] = state.admissions;
  expect(attempt && await authority.claim(target, attempt)).toMatchObject({
    kind: 'settled', outcome: { kind: 'known-unsent', code: 'BOT_WORK_GOAL_INFERENCE_CHANGED' },
  });
  expect(state.requests).toEqual([]);
});

const uncertainKinds = ['failure', 'catalog', 'timeout'] as const;
it.each(uncertainKinds)('retains uncertain %s outcomes without replaying their effect', async (kind: typeof uncertainKinds[number]) => {
  const { state, authority, inference } = await fixture();
  const failure = new Error('Connection ended without an acknowledgement');
  state.replies = [kind === 'failure' ? { kind, error: failure } : { kind }];
  const pending = inference().generateSmallModelText({ prompt: 'Audit', timeoutMs: kind === 'timeout' ? 100 : undefined });
  switch (kind) {
    case 'failure': await expect(pending).rejects.not.toBeInstanceOf(SmallModelAdmissionRefusedError); break;
    case 'catalog': await expect(pending).rejects.toMatchObject({ cause: { code: 'BOT_WORK_GOAL_ATTEMPT_UNRESOLVED' } }); break;
    case 'timeout': await expect(pending).rejects.toMatchObject({ code: 'generation-timeout', statusCode: 504 }); break;
    default: kind satisfies never;
  }
  const [attempt] = state.admissions;
  expect(attempt && await authority.claim(target, attempt)).toMatchObject({
    kind: 'settled', outcome: { kind: 'uncertain', code: 'BOT_WORK_GOAL_INFERENCE_UNCERTAIN' },
  });

  await expect(inference('different-request').generateSmallModelText({ prompt: 'Audit' }))
    .rejects.toMatchObject({ cause: { code: 'BOT_WORK_GOAL_ATTEMPT_UNRESOLVED' } });

  expect(state.requests).toHaveLength(1);
});

it('retains pending authority when saving a returned result fails and never repeats the send', async () => {
  const { state, inference } = await fixture();
  state.onRequest = () => { vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('Receipt write failed')); };
  await expect(inference().generateSmallModelText({ prompt: 'Audit' }))
    .rejects.toMatchObject({ cause: { message: 'Receipt write failed' } });
  vi.restoreAllMocks();

  await expect(inference().generateSmallModelText({ prompt: 'Audit' }))
    .rejects.toMatchObject({ cause: { code: 'BOT_WORK_GOAL_INFERENCE_REPLAY' } });

  expect(state.requests).toHaveLength(1);
});
