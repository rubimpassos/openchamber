import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createLimitFailoverRuntime } from './runtime.js';
import { classifyLimitFailure, DEFAULT_EXHAUSTION_MS, parseLimitResetAt, parseModelSetting } from './policy.js';

const NOW = Date.parse('2026-10-20T10:00:00.000Z');
const ACCOUNT_A = { id: 'cred_a', label: 'Work' };
const ACCOUNT_B = { id: 'cred_b', label: 'Personal' };
const ACCOUNT_C = { id: 'cred_c', label: 'Spare' };

const temporaryDirectories = [];
afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const createRuntime = ({ settings = { accountSwitchProviders: ['anthropic'] }, now = () => NOW } = {}) => {
  const broadcastUiEvent = vi.fn();
  const runtime = createLimitFailoverRuntime({
    fsPromises: fs,
    path,
    instanceDir: os.tmpdir(),
    readSettings: async () => settings,
    authorizeRequest: (req) => req.headers.authorization === 'Bearer token',
    broadcastUiEvent,
    now,
  });
  return { runtime, broadcastUiEvent };
};

const quotaReport = (overrides = {}) => ({
  sessionID: 'ses_1',
  providerID: 'anthropic',
  modelID: 'claude-opus',
  error: { type: 'provider.quota', message: 'usage limit reached', body: null },
  proposed: { retry: false },
  credentials: [ACCOUNT_A, ACCOUNT_B],
  activeCredentialID: ACCOUNT_A.id,
  ...overrides,
});

describe('limit failure classification', () => {
  it('counts a quota error and a rate limit that waits a minute or more', () => {
    expect(classifyLimitFailure(quotaReport(), NOW)).not.toBeNull();
    const rateLimit = (delay) => quotaReport({ error: { type: 'provider.rate-limit', message: '', body: null }, proposed: { retry: true, delay } });
    expect(classifyLimitFailure(rateLimit(15 * 60_000), NOW)).not.toBeNull();
    expect(classifyLimitFailure(rateLimit(8_000), NOW)).toBeNull();
    expect(classifyLimitFailure(quotaReport({ error: { type: 'provider.auth', message: '', body: null } }), NOW)).toBeNull();
  });

  it('reads the reset from the body, and skips an account an hour when the body says nothing', () => {
    const body = (value) => ({ type: 'provider.quota', message: '', body: JSON.stringify(value) });
    expect(parseLimitResetAt(body({ error: { resets_in_seconds: 7200 } }), NOW)).toBe(NOW + 7_200_000);
    expect(parseLimitResetAt(body({ error: { type: 'rate_limit', resets_at: '2026-10-20T12:20:00.000Z' } }), NOW)).toBe(Date.parse('2026-10-20T12:20:00.000Z'));
    expect(parseLimitResetAt(body({ resets_at: Math.floor(NOW / 1000) + 600 }), NOW)).toBe(NOW + 600_000);
    expect(parseLimitResetAt(body({ resets_at: '2026-10-19T00:00:00.000Z' }), NOW)).toBeNull();
    expect(classifyLimitFailure(quotaReport(), NOW)).toEqual({ resetAt: NOW + DEFAULT_EXHAUSTION_MS, scope: { kind: 'account' }, named: false });
  });

  it('counts OpenCode free-tier exhaustion, Console spend limits and the Go limit as quota errors', () => {
    for (const type of ['provider.free-limit', 'provider.budget-limit', 'provider.model-budget-limit', 'provider.go-limit']) {
      const report = quotaReport({ providerID: 'opencode', error: { type, message: '', body: null } });
      expect(classifyLimitFailure(report, NOW)).toEqual({ resetAt: NOW + DEFAULT_EXHAUSTION_MS, scope: { kind: 'account' }, named: false });
    }
  });

  it('counts the ChatGPT plan limits OpenCode types apart since 2.2.2, even when they arrive as a rate limit', () => {
    const limit = (code) => ({ code, message: 'Limit', resets_in_seconds: 5 * 3600 });
    for (const [type, body] of [
      ['provider.chatgpt-limit', { error: limit('subscription_sharing_usage_limit_exceeded') }],
      ['provider.chatgpt-workspace-limit', { error: limit('subscription_sharing_workplace_individual_usage_limit_exceeded') }],
      // A streamed failure: OpenCode passes the whole `response.failed` frame as the body.
      ['provider.chatgpt-limit', { type: 'response.failed', response: { status: 'failed', error: limit('subscription_sharing_usage_limit_exceeded') } }],
    ]) {
      const report = quotaReport({
        providerID: 'openai',
        error: { type, message: '', body: JSON.stringify(body) },
        proposed: { retry: true, delay: 2_000 },
      });
      expect(classifyLimitFailure(report, NOW)).toEqual({ resetAt: NOW + 5 * 3_600_000, scope: { kind: 'account' }, named: true });
    }
  });

  it('takes the reset from retryAfterMs before the body, and ignores a zero wait', () => {
    const error = (retryAfterMs) => ({ type: 'provider.quota', message: '', body: JSON.stringify({ resets_in_seconds: 7200 }), retryAfterMs });
    expect(parseLimitResetAt(error(5 * 60_000), NOW)).toBe(NOW + 300_000);
    expect(parseLimitResetAt(error(0), NOW)).toBe(NOW + 7_200_000);
    const longRateLimit = quotaReport({
      error: { type: 'provider.rate-limit', message: '', body: null, retryAfterMs: 10 * 60_000 },
      proposed: { retry: true, delay: 10_000 },
    });
    expect(classifyLimitFailure(longRateLimit, NOW)).toEqual({ resetAt: NOW + 600_000, scope: { kind: 'account' }, named: true });
  });

  it('treats a rejected rate limit as exhausted when only the captured headers say the reset', () => {
    // The Fable case: a 429 with no retry-after and no reset in the rewritten
    // body, whose anthropic-ratelimit-unified-* headers name the window.
    const fable = quotaReport({
      modelID: 'claude-fable-5-2',
      error: { type: 'provider.rate-limit', message: '', body: null },
      proposed: { retry: false },
      captured: { status: 'rejected', resetAt: NOW + 3 * 24 * 60 * 60_000, claim: 'seven_day_fable' },
    });
    expect(classifyLimitFailure(fable, NOW)).toEqual({
      resetAt: NOW + 3 * 24 * 60 * 60_000,
      scope: { kind: 'model', family: 'fable' },
      named: true,
    });
    const short = quotaReport({
      error: { type: 'provider.rate-limit', message: '', body: null },
      proposed: { retry: true, delay: 8_000 },
      captured: { status: 'allowed', resetAt: NOW + 20_000 },
    });
    expect(classifyLimitFailure(short, NOW)).toBeNull();
  });

  it('scopes the mark to the claim, falling back to the session model family', () => {
    const scoped = (claim, modelID = 'claude-opus-5-5') => classifyLimitFailure(quotaReport({
      modelID,
      error: { type: 'provider.quota', message: '', body: null },
      captured: { status: 'rejected', resetAt: NOW + 3_600_000, claim },
    }), NOW)?.scope;
    expect(scoped('seven_day_opus')).toEqual({ kind: 'model', family: 'opus' });
    expect(scoped('seven_day_sonnet', 'claude-sonnet-5-5')).toEqual({ kind: 'model', family: 'sonnet' });
    expect(scoped('seven_day_cowork', 'claude-opus-5-5')).toEqual({ kind: 'model', family: 'opus' });
    expect(scoped('five_hour')).toEqual({ kind: 'account' });
    expect(scoped('seven_day')).toEqual({ kind: 'account' });
  });

  it('treats a short rate limit as a throttle even when the body names a near reset', () => {
    const report = quotaReport({
      error: { type: 'provider.rate-limit', message: '', body: JSON.stringify({ retry_after: 20 }) },
      proposed: { retry: true, delay: 20_000 },
    });
    expect(classifyLimitFailure(report, NOW)).toBeNull();
  });

  it('parses the stored fallback model, keeping slashes in the model id', () => {
    expect(parseModelSetting('openrouter/anthropic/claude-sonnet')).toEqual({ providerID: 'openrouter', id: 'anthropic/claude-sonnet' });
    expect(parseModelSetting('openai/gpt-5.6', 'high')).toEqual({ providerID: 'openai', id: 'gpt-5.6', variant: 'high' });
    expect(parseModelSetting('openai/gpt-5.6', '')).toEqual({ providerID: 'openai', id: 'gpt-5.6' });
    expect(parseModelSetting('nomodel')).toBeNull();
    expect(parseModelSetting('')).toBeNull();
  });
});

describe('limit failover decisions', () => {
  const pinnedApp = (settings) => {
    const created = createRuntime(settings);
    const app = express();
    created.runtime.registerRoutes(app, express);
    created.runtime.registerUiRoutes(app, express);
    return { ...created, app };
  };

  // The plugin made the switch it was told to; an open switch holds every later decision.
  const applied = async (runtime, report) => {
    const answer = await runtime.decide(report);
    if (answer.ticket) runtime.settle(answer.ticket, true);
    return answer;
  };

  it('switches an opted-in provider to its next account, and announces it once the plugin made the switch', async () => {
    const { runtime, broadcastUiEvent } = createRuntime();
    const answer = await runtime.decide(quotaReport());
    expect(answer).toMatchObject({ action: 'use-credential', credentialID: ACCOUNT_B.id });
    expect(broadcastUiEvent).not.toHaveBeenCalled();

    expect(runtime.settle(answer.ticket, true)).toBe(true);
    expect(broadcastUiEvent).toHaveBeenCalledWith({
      type: 'openchamber:limit-failover',
      properties: { kind: 'account', sessionId: 'ses_1', providerId: 'anthropic', fromAccount: 'Work', toAccount: 'Personal', borrowed: false },
    });
    // A ticket settles once.
    expect(runtime.settle(answer.ticket, true)).toBe(false);
  });

  it('announces an account the plugin borrowed as borrowed, with the reset its borrow lasts until', async () => {
    const { runtime, broadcastUiEvent } = createRuntime();
    const answer = await runtime.decide(quotaReport());
    expect(answer.resetAt).toBeGreaterThan(NOW);
    runtime.settle(answer.ticket, true, true);
    expect(broadcastUiEvent.mock.calls[0][0].properties).toMatchObject({ kind: 'account', toAccount: 'Personal', borrowed: true });
  });

  it('announces nothing for a switch the plugin could not make, and forgets it', async () => {
    let now = NOW;
    const { runtime, broadcastUiEvent } = createRuntime({ now: () => now });
    const answer = await runtime.decide(quotaReport({ sessionID: 'ses_1' }));
    runtime.settle(answer.ticket, false);
    expect(broadcastUiEvent).not.toHaveBeenCalled();
    now += 1_000;
    // B was never made active, so a failure on B is B's own: no grace retry.
    const onB = quotaReport({ sessionID: 'ses_2', credentials: [ACCOUNT_B, ACCOUNT_A], activeCredentialID: ACCOUNT_B.id });
    await expect(runtime.decide(onB)).resolves.toEqual({ action: 'none', exhausted: true });
  });

  it('waits out a Z.ai quota reset named in the message, instead of stopping', async () => {
    const { runtime } = createRuntime({ settings: {} });
    // 20:00 Beijing is 12:00 UTC, two hours after NOW.
    const report = quotaReport({
      providerID: 'zai-coding-plan',
      modelID: 'glm-5.3',
      error: { type: 'provider.quota', message: 'Usage limit reached for 5 hour. Your limit will reset at 2026-10-20 20:00:00', body: null },
    });
    await expect(runtime.decide(report)).resolves.toEqual({ action: 'wait', delay: 2 * 60 * 60_000 + 15_000 });
  });

  it('does not wait out a reset more than a day away', async () => {
    const { runtime } = createRuntime({ settings: {} });
    const report = quotaReport({
      providerID: 'zai-coding-plan',
      modelID: 'glm-5.3',
      error: { type: 'provider.quota', message: 'Usage limit reached. Your limit will reset at 2026-10-22 20:00:00', body: null },
    });
    await expect(runtime.decide(report)).resolves.toEqual({ action: 'none', exhausted: true });
  });

  it('leaves a provider the user did not opt in alone', async () => {
    const { runtime } = createRuntime({ settings: { accountSwitchProviders: ['openai'] } });
    await expect(runtime.decide(quotaReport())).resolves.toEqual({ action: 'none', exhausted: true });
  });

  it('ignores invalid stored selections and non-array account settings', async () => {
    const { runtime } = createRuntime({
      settings: { accountSwitchProviders: 'anthropic', fallbackModel: 123, fallbackVariant: {} },
    });
    await expect(runtime.decide(quotaReport())).resolves.toEqual({ action: 'none', exhausted: true });
    const fallback = createRuntime({
      settings: { fallbackModel: 'openai/gpt-5.6', fallbackVariant: 123 },
    });
    await expect(fallback.runtime.decide(quotaReport()))
      .resolves.toMatchObject({ action: 'switch-model', model: { providerID: 'openai', id: 'gpt-5.6' } });
  });

  it('ignores a short throttle', async () => {
    const { runtime } = createRuntime();
    const report = quotaReport({ error: { type: 'provider.rate-limit', message: '', body: null }, proposed: { retry: true, delay: 4_000 } });
    await expect(runtime.decide(report)).resolves.toEqual({ action: 'none' });
  });

  it('offers every stored account when no stored account is active', async () => {
    const { runtime } = createRuntime();
    // An environment key serves the provider; the stored accounts are all candidates, the last one too.
    await expect(runtime.decide(quotaReport({ credentials: [ACCOUNT_B], activeCredentialID: undefined })))
      .resolves.toMatchObject({ action: 'use-credential', credentialID: ACCOUNT_B.id });
  });

  it('moves to the fallback model once every account has run out', async () => {
    let now = NOW;
    const { runtime, broadcastUiEvent } = createRuntime({
      settings: { accountSwitchProviders: ['anthropic'], fallbackModel: 'openai/gpt-5.6' },
      now: () => now,
    });
    await applied(runtime, quotaReport());
    now += 2 * 60_000;
    const answer = await runtime.decide(quotaReport({ credentials: [ACCOUNT_B, ACCOUNT_A], activeCredentialID: ACCOUNT_B.id }));
    expect(answer).toMatchObject({ action: 'switch-model', model: { providerID: 'openai', id: 'gpt-5.6' } });
    runtime.settle(answer.ticket, true);
    expect(broadcastUiEvent).toHaveBeenLastCalledWith({
      type: 'openchamber:limit-failover',
      properties: { kind: 'model', sessionId: 'ses_1', providerId: 'anthropic', modelId: 'claude-opus', toProviderId: 'openai', toModelId: 'gpt-5.6' },
    });
  });

  it('switches to the fallback model with its thinking level', async () => {
    const { runtime } = createRuntime({ settings: { fallbackModel: 'openai/gpt-5.6', fallbackVariant: 'high' } });
    await expect(runtime.decide(quotaReport()))
      .resolves.toMatchObject({ action: 'switch-model', model: { providerID: 'openai', id: 'gpt-5.6', variant: 'high' } });
  });

  it('uses the fallback model without account switching, and stops on the fallback itself', async () => {
    const { runtime } = createRuntime({ settings: { fallbackModel: 'anthropic/claude-sonnet' } });
    await expect(applied(runtime, quotaReport()))
      .resolves.toMatchObject({ action: 'switch-model', model: { providerID: 'anthropic', id: 'claude-sonnet' } });
    await expect(runtime.decide(quotaReport({ modelID: 'claude-sonnet' }))).resolves.toEqual({ action: 'none', exhausted: true });
  });

  it('skips an account that ran out until its reset, then offers it again', async () => {
    let now = NOW;
    const { runtime } = createRuntime({ now: () => now });
    const three = [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C];
    await applied(runtime, quotaReport({ credentials: three }));
    now += 2 * 60_000;
    await expect(applied(runtime, quotaReport({ credentials: three, activeCredentialID: ACCOUNT_B.id })))
      .resolves.toMatchObject({ action: 'use-credential', credentialID: ACCOUNT_C.id });
    now += 2 * 60_000;
    await expect(applied(runtime, quotaReport({ credentials: three, activeCredentialID: ACCOUNT_C.id })))
      .resolves.toEqual({ action: 'none', exhausted: true });
    now += DEFAULT_EXHAUSTION_MS;
    await expect(applied(runtime, quotaReport({ credentials: three, activeCredentialID: ACCOUNT_C.id })))
      .resolves.toMatchObject({ action: 'use-credential', credentialID: ACCOUNT_A.id });
  });

  it('skips an account only as long as the rate limit says to wait', async () => {
    let now = NOW;
    const { runtime } = createRuntime({ now: () => now });
    const longRateLimit = (overrides) => quotaReport({
      error: { type: 'provider.rate-limit', message: '', body: null },
      proposed: { retry: true, delay: 180_000 },
      ...overrides,
    });
    await applied(runtime, longRateLimit({}));
    now += 4 * 60_000;
    // A's three-minute wait is over, so A is the way out when B runs out.
    await expect(runtime.decide(longRateLimit({ credentials: [ACCOUNT_B, ACCOUNT_A], activeCredentialID: ACCOUNT_B.id })))
      .resolves.toMatchObject({ action: 'use-credential', credentialID: ACCOUNT_A.id });
  });

  it('gives another session one retry on the account just switched to, without blaming it', async () => {
    let now = NOW;
    const { runtime } = createRuntime({ now: () => now });
    const first = await runtime.decide(quotaReport({ sessionID: 'ses_1' }));
    runtime.settle(first.ticket, true);
    now += 1_000;
    // ses_2's request went out with A, but the plugin reads B as active by now.
    const stale = quotaReport({ sessionID: 'ses_2', credentials: [ACCOUNT_B, ACCOUNT_A], activeCredentialID: ACCOUNT_B.id });
    await expect(runtime.decide(stale)).resolves.toEqual({ action: 'retry' });
    // A second failure on B from the same session is real: B has run out too.
    await expect(runtime.decide(stale)).resolves.toEqual({ action: 'none', exhausted: true });
  });

  it('a model-scoped mark rules out only that family on the account', async () => {
    let now = NOW;
    const { runtime } = createRuntime({ now: () => now });
    const familyLimit = (family, claim, overrides = {}) => quotaReport({
      modelID: `claude-${family}-5-5`,
      error: { type: 'provider.rate-limit', message: '', body: null },
      proposed: { retry: false },
      captured: { status: 'rejected', resetAt: now + 24 * 60 * 60_000, claim },
      ...overrides,
    });
    // A runs out of Fable only: the Fable session moves to B...
    await expect(applied(runtime, familyLimit('fable', 'seven_day_fable')))
      .resolves.toMatchObject({ action: 'use-credential', credentialID: ACCOUNT_B.id });
    now += 2 * 60_000;
    // ...then B's five-hour window runs out with A only out of Fable: A still
    // serves every other model, so it is the way out.
    await expect(applied(runtime, familyLimit('sonnet', 'five_hour', {
      credentials: [ACCOUNT_B, ACCOUNT_A],
      activeCredentialID: ACCOUNT_B.id,
      captured: { status: 'rejected', resetAt: now + 3_600_000, claim: 'five_hour' },
    }))).resolves.toMatchObject({ action: 'use-credential', credentialID: ACCOUNT_A.id });
    // A Fable session is offered neither until A's mark lifts.
    now += 2 * 60_000;
    await expect(runtime.decide(familyLimit('fable', 'seven_day_fable', {
      credentials: [ACCOUNT_B, ACCOUNT_A],
      activeCredentialID: ACCOUNT_B.id,
    }))).resolves.toEqual({ action: 'none', exhausted: true });
    now += 24 * 60 * 60_000;
    await expect(applied(runtime, familyLimit('fable', 'seven_day_fable', {
      credentials: [ACCOUNT_B, ACCOUNT_A],
      activeCredentialID: ACCOUNT_B.id,
    }))).resolves.toMatchObject({ action: 'use-credential', credentialID: ACCOUNT_A.id });
  });

  it('gives no grace retry on an account the failover moved to that is already out for the model', async () => {
    let now = NOW;
    const { runtime } = createRuntime({ now: () => now });
    const familyLimit = (family, claim, overrides = {}) => quotaReport({
      modelID: `claude-${family}-5-5`,
      error: { type: 'provider.rate-limit', message: '', body: null },
      proposed: { retry: false },
      captured: { status: 'rejected', resetAt: now + 24 * 60 * 60_000, claim },
      ...overrides,
    });
    await applied(runtime, familyLimit('fable', 'seven_day_fable'));
    now += 2 * 60_000;
    // B runs out for the whole account and the failover moves back to A,
    // which still serves Sonnet.
    await expect(applied(runtime, familyLimit('sonnet', 'five_hour', {
      credentials: [ACCOUNT_B, ACCOUNT_A],
      activeCredentialID: ACCOUNT_B.id,
      captured: { status: 'rejected', resetAt: now + 3_600_000, claim: 'five_hour' },
    }))).resolves.toMatchObject({ action: 'use-credential', credentialID: ACCOUNT_A.id });
    // A Fable request on A inside the grace is a repeat on a spent window.
    await expect(runtime.decide(familyLimit('fable', 'seven_day_fable', { sessionID: 'ses_2' })))
      .resolves.toEqual({ action: 'none', exhausted: true });
  });

  it('fails a fixed session on its own account without touching the active one', async () => {
    const { runtime, app } = pinnedApp();
    await request(app).put('/api/openchamber/limit-failover/session-account')
      .send({ sessionID: 'ses_1', providerID: 'anthropic', mode: 'fixed', credentialID: ACCOUNT_B.id })
      .expect(200);
    // The session's request went out on B while A stays active for everyone else.
    await expect(runtime.decide(quotaReport({ sessionID: 'ses_1', usedCredentialID: ACCOUNT_B.id })))
      .resolves.toEqual({ action: 'fail' });
    const list = await request(app).get('/api/openchamber/limit-failover/accounts?providerID=anthropic').expect(200);
    const marked = list.body.accounts.map((account) => account.id);
    expect(marked).toEqual([ACCOUNT_B.id]);
    // Another session keeps the global behavior on A, and skips B, which ran out.
    await expect(runtime.decide(quotaReport({ sessionID: 'ses_2', credentials: [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C] })))
      .resolves.toMatchObject({ action: 'use-credential', credentialID: ACCOUNT_C.id });
  });

  it('retries a pinned session on its pin when its request ran on the active account, then treats the pin as out', async () => {
    let now = NOW;
    const created = createRuntime({ now: () => now });
    const app = express();
    created.runtime.registerUiRoutes(app, express);
    await request(app).put('/api/openchamber/limit-failover/session-account')
      .send({ sessionID: 'ses_1', providerID: 'anthropic', mode: 'fixed', credentialID: ACCOUNT_B.id })
      .expect(200);
    await expect(created.runtime.decide(quotaReport({ sessionID: 'ses_1' }))).resolves.toEqual({ action: 'retry', resigned: true });
    // The plugin still could not sign with B: B counts as out, and the fixed turn ends.
    await expect(created.runtime.decide(quotaReport({ sessionID: 'ses_1' }))).resolves.toEqual({ action: 'fail' });
    now += 61_000;
    await expect(created.runtime.decide(quotaReport({ sessionID: 'ses_1' }))).resolves.toEqual({ action: 'fail' });
    now += DEFAULT_EXHAUSTION_MS;
    await expect(created.runtime.decide(quotaReport({ sessionID: 'ses_1', usedCredentialID: ACCOUNT_A.id })))
      .resolves.toEqual({ action: 'retry', resigned: true });
  });

  it('moves a preferred session alone to another account, and back to its pin once the mark lifts', async () => {
    let now = NOW;
    const created = createRuntime({ now: () => now });
    const app = express();
    created.runtime.registerRoutes(app, express);
    created.runtime.registerUiRoutes(app, express);
    const accountOf = (sessionID, modelID = 'claude-opus') => request(app)
      .post('/api/openchamber/limit-failover/request-account')
      .set('authorization', 'Bearer token')
      .send({ sessionID, providerID: 'anthropic', modelID, activeCredentialID: ACCOUNT_A.id })
      .expect(200)
      .then((response) => response.body);
    await request(app).put('/api/openchamber/limit-failover/session-account')
      .send({ sessionID: 'ses_1', providerID: 'anthropic', mode: 'preferred', credentialID: ACCOUNT_B.id })
      .expect(200);
    await expect(accountOf('ses_1')).resolves.toEqual({ credentialID: ACCOUNT_B.id, strict: false });
    await expect(accountOf('ses_2')).resolves.toEqual({ credentialID: null, strict: false });

    const credentials = [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C];
    await expect(created.runtime.decide(quotaReport({ sessionID: 'ses_1', credentials, usedCredentialID: ACCOUNT_B.id })))
      .resolves.toEqual({ action: 'retry', resigned: true });
    expect(created.broadcastUiEvent).toHaveBeenCalledWith({
      type: 'openchamber:limit-failover',
      properties: { kind: 'account', sessionId: 'ses_1', providerId: 'anthropic', fromAccount: ACCOUNT_B.label, toAccount: ACCOUNT_C.label, borrowed: true },
    });
    await expect(accountOf('ses_1')).resolves.toEqual({ credentialID: ACCOUNT_C.id, strict: false });
    // The active account never moved.
    await expect(accountOf('ses_2')).resolves.toEqual({ credentialID: null, strict: false });
    const shown = await request(app).get('/api/openchamber/limit-failover/session-account?sessionID=ses_1&providerID=anthropic').expect(200);
    expect(shown.body.account).toBe(ACCOUNT_C.id);

    now += DEFAULT_EXHAUSTION_MS + 1;
    await expect(accountOf('ses_1')).resolves.toEqual({ credentialID: ACCOUNT_B.id, strict: false });
  });

  it('prefers the account with the most headroom in the failing family', async () => {
    const { runtime, app } = pinnedApp();
    const planUsage = (fablePercent, weeklyPercent) => ({
      five_hour: { utilization: 1, resets_at: null },
      seven_day: { utilization: weeklyPercent, resets_at: null },
      limits: [
        { kind: 'weekly_all', group: 'weekly', percent: weeklyPercent, resets_at: null, scope: null, is_active: false },
        { kind: 'weekly_scoped', group: 'weekly', percent: fablePercent, resets_at: null, scope: { model: { id: null, display_name: 'Fable' }, surface: null }, is_active: false },
      ],
    });
    const three = [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C];
    await request(app).post('/api/openchamber/limit-failover/usage')
      .set('authorization', 'Bearer token')
      .send({
        providerID: 'anthropic',
        accounts: [
          { id: ACCOUNT_A.id, label: ACCOUNT_A.label, usage: planUsage(100, 10) },
          { id: ACCOUNT_B.id, label: ACCOUNT_B.label, usage: planUsage(95, 5) },
          { id: ACCOUNT_C.id, label: ACCOUNT_C.label, usage: planUsage(12, 90) },
        ],
      })
      .expect(200);
    // The provider's own order after A is B; Fable headroom picks C instead.
    await expect(runtime.decide(quotaReport({
      modelID: 'claude-fable-5-2',
      credentials: three,
      error: { type: 'provider.rate-limit', message: '', body: null },
      proposed: { retry: false },
      captured: { status: 'rejected', resetAt: NOW + 3_600_000, claim: 'seven_day_fable' },
    }))).resolves.toMatchObject({ action: 'use-credential', credentialID: ACCOUNT_C.id });
  });

  it('switches once when two sessions report the same account together', async () => {
    const { runtime, broadcastUiEvent } = createRuntime();
    const firstAnswer = runtime.decide(quotaReport({ sessionID: 'ses_1' }));
    const secondAnswer = runtime.decide(quotaReport({ sessionID: 'ses_2' }));
    const first = await firstAnswer;
    expect(first).toMatchObject({ action: 'use-credential', credentialID: ACCOUNT_B.id });
    runtime.settle(first.ticket, true);
    const second = await secondAnswer;
    expect(second).toMatchObject({ action: 'use-credential', credentialID: ACCOUNT_B.id });
    runtime.settle(second.ticket, true);
    expect(broadcastUiEvent).toHaveBeenCalledTimes(1);
  });

  it('holds an extension switch until the plugin settles the account write it was told to make', async () => {
    vi.useFakeTimers();
    try {
      const { runtime } = createRuntime();
      const answer = await runtime.decide(quotaReport());
      const extensionWrite = vi.fn(async () => 'written');
      const written = runtime.withAccountWrite(extensionWrite);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(extensionWrite).not.toHaveBeenCalled();
      runtime.settle(answer.ticket, true);
      await expect(written).resolves.toBe('written');
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets account writes go on when the plugin never settles its switch', async () => {
    vi.useFakeTimers();
    try {
      const { runtime } = createRuntime();
      await runtime.decide(quotaReport());
      const extensionWrite = vi.fn(async () => 'written');
      const written = runtime.withAccountWrite(extensionWrite);
      await vi.advanceTimersByTimeAsync(19_000);
      expect(extensionWrite).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(written).resolves.toBe('written');
    } finally {
      vi.useRealTimers();
    }
  });

  it('holds account writes for a model switch too, until the plugin settles it', async () => {
    vi.useFakeTimers();
    try {
      const { runtime } = createRuntime({ settings: { fallbackModel: 'openai/gpt-5.6' } });
      const answer = await runtime.decide(quotaReport());
      expect(answer).toMatchObject({ action: 'switch-model' });
      const extensionWrite = vi.fn(async () => 'written');
      const written = runtime.withAccountWrite(extensionWrite);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(extensionWrite).not.toHaveBeenCalled();
      runtime.settle(answer.ticket, true);
      await expect(written).resolves.toBe('written');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the grace of a newer extension switch when an older failover switch to that account settles as failed', async () => {
    let now = NOW;
    const { runtime } = createRuntime({ now: () => now });
    const answer = await runtime.decide(quotaReport());
    now += 25_000;
    runtime.noteAccountSwitch(ACCOUNT_B.id);
    runtime.settle(answer.ticket, false);
    const onB = quotaReport({ sessionID: 'ses_2', credentials: [ACCOUNT_B, ACCOUNT_A], activeCredentialID: ACCOUNT_B.id });
    await expect(runtime.decide(onB)).resolves.toEqual({ action: 'retry' });
  });

  it('gives a session one retry on an account an extension just switched to, without blaming it', async () => {
    const { runtime, broadcastUiEvent } = createRuntime();
    runtime.noteAccountSwitch(ACCOUNT_B.id);
    const onB = quotaReport({ credentials: [ACCOUNT_B, ACCOUNT_A], activeCredentialID: ACCOUNT_B.id });
    await expect(runtime.decide(onB)).resolves.toEqual({ action: 'retry' });
    expect(broadcastUiEvent).not.toHaveBeenCalled();
    await expect(runtime.decide(onB)).resolves.toMatchObject({ action: 'use-credential', credentialID: ACCOUNT_A.id });
  });
});

describe('limit failover route', () => {
  const createApp = () => {
    const { runtime } = createRuntime();
    const app = express();
    runtime.registerRoutes(app, express);
    runtime.registerUiRoutes(app, express);
    return app;
  };

  it('refuses a caller without the managed child token', async () => {
    await request(createApp()).post('/api/openchamber/limit-failover').send(quotaReport()).expect(401);
  });

  it('refuses a malformed report', async () => {
    await request(createApp())
      .post('/api/openchamber/limit-failover')
      .set('authorization', 'Bearer token')
      .send({ sessionID: 'ses_1' })
      .expect(400);
  });

  it('frees the account queue when the reporting plugin left before the answer', async () => {
    const deciding = Promise.withResolvers();
    const settingsRead = Promise.withResolvers();
    const runtime = createLimitFailoverRuntime({
      fsPromises: fs,
      path,
      instanceDir: os.tmpdir(),
      readSettings: async () => {
        deciding.resolve();
        await settingsRead.promise;
        return { accountSwitchProviders: ['anthropic'] };
      },
      authorizeRequest: () => true,
    });
    const app = express();
    runtime.registerRoutes(app, express);
    const server = app.listen(0);
    const socketClosed = Promise.withResolvers();
    server.on('connection', (socket) => socket.once('close', socketClosed.resolve));
    const controller = new AbortController();
    try {
      await new Promise((resolve) => server.once('listening', resolve));
      const left = fetch(`http://localhost:${server.address().port}/api/openchamber/limit-failover`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(quotaReport()),
        signal: controller.signal,
      }).catch((error) => error);
      await deciding.promise;
      controller.abort();
      await left;
      await socketClosed.promise;
      settingsRead.resolve();
      // Without the release the write would wait out the 30-second lease and the test would time out.
      await expect(runtime.withAccountWrite(async () => 'written')).resolves.toBe('written');
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('answers a valid report', async () => {
    const response = await request(createApp())
      .post('/api/openchamber/limit-failover')
      .set('authorization', 'Bearer token')
      .send(quotaReport())
      .expect(200);
    expect(response.body).toMatchObject({ action: 'use-credential', credentialID: ACCOUNT_B.id });
  });

  it('settles a ticket only for the managed child, once', async () => {
    const app = createApp();
    const decided = await request(app)
      .post('/api/openchamber/limit-failover')
      .set('authorization', 'Bearer token')
      .send(quotaReport())
      .expect(200);
    await request(app).post('/api/openchamber/limit-failover/settle').send({ ticket: decided.body.ticket, applied: true }).expect(401);
    await request(app).post('/api/openchamber/limit-failover/settle').set('authorization', 'Bearer token').send({ ticket: 1 }).expect(400);
    const settled = await request(app)
      .post('/api/openchamber/limit-failover/settle')
      .set('authorization', 'Bearer token')
      .send({ ticket: decided.body.ticket, applied: true })
      .expect(200);
    expect(settled.body).toEqual({ settled: true });
  });

  it('stores, reads and clears a session account pin', async () => {
    const app = createApp();
    await request(app).put('/api/openchamber/limit-failover/session-account')
      .send({ sessionID: 'ses_1', providerID: 'anthropic', mode: 'preferred' })
      .expect(400);
    await request(app).put('/api/openchamber/limit-failover/session-account')
      .send({ sessionID: 'ses_1', providerID: 'anthropic', mode: 'fixed', credentialID: ACCOUNT_A.id })
      .expect(200);
    const read = await request(app).get('/api/openchamber/limit-failover/session-account?sessionID=ses_1').expect(200);
    expect(read.body.config).toMatchObject({ sessionID: 'ses_1', providerID: 'anthropic', mode: 'fixed', credentialID: ACCOUNT_A.id });
    await request(app).get('/api/openchamber/limit-failover/session-account').expect(400);
    await request(app).put('/api/openchamber/limit-failover/session-account')
      .send({ sessionID: 'ses_1', providerID: 'anthropic', mode: 'global' })
      .expect(200, { config: null });
    const cleared = await request(app).get('/api/openchamber/limit-failover/session-account?sessionID=ses_1').expect(200);
    expect(cleared.body.config).toBeNull();
  });

  it('returns a global session to the provider preferred account when its turn starts', async () => {
    const app = createApp();
    const promptHook = (body) => request(app).post('/api/openchamber/limit-failover/session-account')
      .set('authorization', 'Bearer token')
      .send(body);
    await request(app).post('/api/openchamber/limit-failover/session-account').send({ sessionID: 'ses_1' }).expect(401);
    await promptHook({}).expect(400);
    // No preferred account: the active one stays.
    await promptHook({ sessionID: 'ses_1', providerID: 'anthropic', activeCredentialID: ACCOUNT_B.id }).expect(200, { activate: null });

    await request(app).put('/api/openchamber/limit-failover/provider-account')
      .send({ providerID: 'anthropic', credentialID: ACCOUNT_A.id })
      .expect(200);
    const stored = await request(app).get('/api/openchamber/limit-failover/provider-account?providerID=anthropic').expect(200);
    expect(stored.body.config).toMatchObject({ providerID: 'anthropic', credentialID: ACCOUNT_A.id });
    await promptHook({ sessionID: 'ses_1', providerID: 'anthropic', activeCredentialID: ACCOUNT_B.id }).expect(200, { activate: ACCOUNT_A.id });
    await promptHook({ sessionID: 'ses_1', providerID: 'anthropic', activeCredentialID: ACCOUNT_A.id }).expect(200, { activate: null });

    // A pinned session never moves the active credential.
    await request(app).put('/api/openchamber/limit-failover/session-account')
      .send({ sessionID: 'ses_2', providerID: 'anthropic', mode: 'fixed', credentialID: ACCOUNT_B.id })
      .expect(200);
    await promptHook({ sessionID: 'ses_2', providerID: 'anthropic', activeCredentialID: ACCOUNT_B.id }).expect(200, { activate: null });

    await request(app).put('/api/openchamber/limit-failover/provider-account')
      .send({ providerID: 'anthropic', credentialID: null })
      .expect(200, { config: null });
    await promptHook({ sessionID: 'ses_1', providerID: 'anthropic', activeCredentialID: ACCOUNT_B.id }).expect(200, { activate: null });
  });

  it('keeps the preferred account out while any of its limits is out', async () => {
    const app = createApp();
    await request(app).put('/api/openchamber/limit-failover/provider-account')
      .send({ providerID: 'anthropic', credentialID: ACCOUNT_A.id })
      .expect(200);
    // A runs out of Fable only. Putting it back for a Sonnet turn would send
    // the sessions on Fable back to the spent window.
    await request(app).post('/api/openchamber/limit-failover')
      .set('authorization', 'Bearer token')
      .send(quotaReport({
        sessionID: 'ses_9',
        modelID: 'claude-fable-5-2',
        error: { type: 'provider.rate-limit', message: '', body: null },
        proposed: { retry: false },
        captured: { status: 'rejected', resetAt: NOW + 24 * 60 * 60_000, claim: 'seven_day_fable' },
      }))
      .expect(200);
    await request(app).post('/api/openchamber/limit-failover/session-account')
      .set('authorization', 'Bearer token')
      .send({ sessionID: 'ses_1', providerID: 'anthropic', modelID: 'claude-sonnet-5-5', activeCredentialID: ACCOUNT_B.id })
      .expect(200, { activate: null });
  });

  it('moves a preferred session whose pin cannot take its requests, instead of retrying on the spent account', async () => {
    const { runtime } = createRuntime();
    const app = express();
    runtime.registerRoutes(app, express);
    runtime.registerUiRoutes(app, express);
    await request(app).put('/api/openchamber/limit-failover/session-account')
      .send({ sessionID: 'ses_1', providerID: 'anthropic', mode: 'preferred', credentialID: ACCOUNT_B.id })
      .expect(200);
    const credentials = [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C];
    // The plugin could not sign with B, so the request ran on the active A.
    await expect(runtime.decide(quotaReport({ sessionID: 'ses_1', credentials }))).resolves.toEqual({ action: 'retry', resigned: true });
    // The retry went out on A again: B is out of the rotation, the session moves to C.
    await expect(runtime.decide(quotaReport({ sessionID: 'ses_1', credentials }))).resolves.toEqual({ action: 'retry', resigned: true });
    const answer = await request(app).post('/api/openchamber/limit-failover/request-account')
      .set('authorization', 'Bearer token')
      .send({ sessionID: 'ses_1', providerID: 'anthropic', modelID: 'claude-opus', activeCredentialID: ACCOUNT_A.id })
      .expect(200);
    expect(answer.body).toEqual({ credentialID: ACCOUNT_C.id, strict: false });
  });

  it('stops when the account a preferred session moved to cannot take its requests either', async () => {
    const { runtime, broadcastUiEvent } = createRuntime();
    const app = express();
    runtime.registerUiRoutes(app, express);
    await request(app).put('/api/openchamber/limit-failover/session-account')
      .send({ sessionID: 'ses_1', providerID: 'anthropic', mode: 'preferred', credentialID: ACCOUNT_B.id })
      .expect(200);
    const report = (usedCredentialID) => quotaReport({ sessionID: 'ses_1', credentials: [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C], usedCredentialID });
    // B is spent, so the session moves to C. C cannot sign, so every request goes out on the active A, also spent.
    await expect(runtime.decide(report(ACCOUNT_B.id))).resolves.toEqual({ action: 'retry', resigned: true });
    await expect(runtime.decide(report(ACCOUNT_A.id))).resolves.toEqual({ action: 'retry', resigned: true });
    await expect(runtime.decide(report(ACCOUNT_A.id))).resolves.toEqual({ action: 'none', exhausted: true });
    expect(broadcastUiEvent).toHaveBeenCalledTimes(1);
    // Only that session gives up on C: another one still switches to it.
    await expect(runtime.decide({ ...report(ACCOUNT_A.id), sessionID: 'ses_2' })).resolves.toMatchObject({ action: 'use-credential', credentialID: ACCOUNT_C.id });
  });

  it('tries every other account once before a preferred session gives up', async () => {
    const { runtime, broadcastUiEvent } = createRuntime();
    const app = express();
    runtime.registerUiRoutes(app, express);
    await request(app).put('/api/openchamber/limit-failover/session-account')
      .send({ sessionID: 'ses_1', providerID: 'anthropic', mode: 'preferred', credentialID: ACCOUNT_B.id })
      .expect(200);
    const credentials = [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C, { ...ACCOUNT_C, id: 'cred_d', label: 'D' }];
    const answers = [];
    // Only the active A can sign, and it is spent.
    for (let attempt = 0; attempt < 12 && answers.at(-1) !== 'none'; attempt += 1) {
      answers.push((await runtime.decide(quotaReport({ sessionID: 'ses_1', credentials, usedCredentialID: ACCOUNT_A.id }))).action);
    }
    // Back to B, to C, again C, to D, again D, then nothing is left.
    expect(answers).toEqual(['retry', 'retry', 'retry', 'retry', 'retry', 'none']);
    expect(broadcastUiEvent.mock.calls.map(([{ properties }]) => properties.toAccount)).toEqual([ACCOUNT_C.label, 'D']);
  });

  it('forgets where a preferred session moved once its account is fixed', async () => {
    const { runtime } = createRuntime();
    const app = express();
    runtime.registerUiRoutes(app, express);
    const pin = (mode) => request(app).put('/api/openchamber/limit-failover/session-account')
      .send({ sessionID: 'ses_1', providerID: 'anthropic', mode, credentialID: ACCOUNT_B.id }).expect(200);
    const report = quotaReport({ sessionID: 'ses_1', credentials: [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C], usedCredentialID: ACCOUNT_B.id });
    await pin('preferred');
    // B is spent, so the session moves to C.
    await expect(runtime.decide(report)).resolves.toEqual({ action: 'retry', resigned: true });
    await pin('fixed');
    await expect(runtime.decide(report)).resolves.toEqual({ action: 'fail' });
  });

  it('names the account a fixed request must use, and fails it closed', async () => {
    const app = createApp();
    const accountOf = (sessionID, providerID = 'anthropic') => request(app)
      .post('/api/openchamber/limit-failover/request-account')
      .set('authorization', 'Bearer token')
      .send({ sessionID, providerID, modelID: 'claude-opus', activeCredentialID: ACCOUNT_A.id });
    await request(app).post('/api/openchamber/limit-failover/request-account').send({ sessionID: 'ses_1', providerID: 'anthropic' }).expect(401);
    await accountOf('ses_1').expect(200, { credentialID: null, strict: false });
    await request(app).put('/api/openchamber/limit-failover/session-account')
      .send({ sessionID: 'ses_1', providerID: 'anthropic', mode: 'fixed', credentialID: ACCOUNT_B.id })
      .expect(200);
    await accountOf('ses_1').expect(200, { credentialID: ACCOUNT_B.id, strict: true });
    // A pin for another provider does not apply.
    await accountOf('ses_1', 'openai').expect(200, { credentialID: null, strict: false });
    const shown = await request(app).get('/api/openchamber/limit-failover/session-account?sessionID=ses_1&providerID=anthropic').expect(200);
    expect(shown.body.account).toBe(ACCOUNT_B.id);
    // A global session shows the active account the plugin last reported.
    const global = await request(app).get('/api/openchamber/limit-failover/session-account?sessionID=ses_2&providerID=anthropic').expect(200);
    expect(global.body).toEqual({ config: null, account: ACCOUNT_A.id });
  });

  it('waits out a fixed session\'s named reset instead of moving it to some other account', async () => {
    const { runtime } = createRuntime();
    const app = express();
    runtime.registerRoutes(app, express);
    runtime.registerUiRoutes(app, express);
    await request(app).put('/api/openchamber/limit-failover/session-account')
      .send({ sessionID: 'ses_1', providerID: 'anthropic', mode: 'fixed', credentialID: ACCOUNT_A.id })
      .expect(200);
    // A is out of Fable, and the session ran on B, which now hits its limit.
    const moved = await runtime.decide(quotaReport({
      sessionID: 'ses_9',
      modelID: 'claude-fable-5-2',
      error: { type: 'provider.rate-limit', message: '', body: null },
      proposed: { retry: false },
      captured: { status: 'rejected', resetAt: NOW + 24 * 60 * 60_000, claim: 'seven_day_fable' },
    }));
    runtime.settle(moved.ticket, true);
    // The pin is out for Fable too, so it does not move to C. The reset is
    // named and within a day, so the turn waits for it instead of stopping.
    await expect(runtime.decide(quotaReport({
      sessionID: 'ses_1',
      modelID: 'claude-fable-5-2',
      credentials: [ACCOUNT_B, ACCOUNT_A, ACCOUNT_C],
      activeCredentialID: ACCOUNT_B.id,
      captured: { status: 'rejected', resetAt: NOW + 3_600_000, claim: 'seven_day_fable' },
    }))).resolves.toEqual({ action: 'wait', delay: 3_600_000 + 15_000 });
  });

  it('reads a pin file written before the preferred account existed, and keeps its pins', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openchamber-session-accounts-'));
    temporaryDirectories.push(dataDir);
    await fs.mkdir(path.join(dataDir, 'limit-failover'));
    const pin = { sessionID: 'ses_1', providerID: 'anthropic', mode: 'fixed', credentialID: ACCOUNT_A.id, updatedAt: NOW };
    await fs.writeFile(path.join(dataDir, 'limit-failover', 'session-accounts.json'), JSON.stringify({ version: 1, sessions: [pin] }));
    const runtime = createLimitFailoverRuntime({
      fsPromises: fs, path, instanceDir: os.tmpdir(), dataDir, readSettings: async () => ({}), authorizeRequest: () => true, now: () => NOW,
    });
    const app = express();
    runtime.registerUiRoutes(app, express);
    await request(app).put('/api/openchamber/limit-failover/provider-account')
      .send({ providerID: 'anthropic', credentialID: ACCOUNT_B.id })
      .expect(200);
    const written = JSON.parse(await fs.readFile(path.join(dataDir, 'limit-failover', 'session-accounts.json'), 'utf8'));
    expect(written.sessions).toEqual([pin]);
    expect(written.providers).toEqual([{ providerID: 'anthropic', credentialID: ACCOUNT_B.id, updatedAt: NOW }]);
  });

  it('serves the usage sweep merged with the exhaustion marks', async () => {
    const app = createApp();
    await request(app).post('/api/openchamber/limit-failover/usage')
      .set('authorization', 'Bearer token')
      .send({
        providerID: 'anthropic',
        accounts: [{ id: ACCOUNT_B.id, label: ACCOUNT_B.label, usage: { five_hour: { utilization: 5, resets_at: null } } }],
      })
      .expect(200);
    await request(app).post('/api/openchamber/limit-failover/usage')
      .set('authorization', 'Bearer token')
      .send({ providerID: 'anthropic', accounts: [] })
      .expect(400);
    await request(app).post('/api/openchamber/limit-failover')
      .set('authorization', 'Bearer token')
      .send(quotaReport())
      .expect(200);
    const list = await request(app).get('/api/openchamber/limit-failover/accounts?providerID=anthropic').expect(200);
    const byId = Object.fromEntries(list.body.accounts.map((account) => [account.id, account]));
    expect(byId[ACCOUNT_B.id].usage.windows['5h'].usedPercent).toBe(5);
    expect(byId[ACCOUNT_A.id].usage).toBeNull();
    expect(byId[ACCOUNT_A.id].exhausted).toEqual([{ scope: '*', resetAt: NOW + DEFAULT_EXHAUSTION_MS }]);
    await request(app).get('/api/openchamber/limit-failover/accounts?providerID=openai')
      .expect(200, { providerID: 'openai', usageAt: null, accounts: [] });
  });

  it('keeps an account last usage, minus lapsed windows, when a sweep could not read it', async () => {
    const app = createApp();
    const sweep = (accounts) => request(app).post('/api/openchamber/limit-failover/usage')
      .set('authorization', 'Bearer token')
      .send({ providerID: 'anthropic', accounts })
      .expect(200);
    await sweep([
      {
        id: ACCOUNT_A.id,
        label: ACCOUNT_A.label,
        usage: {
          five_hour: { utilization: 95, resets_at: new Date(NOW - 60_000).toISOString() },
          seven_day: { utilization: 12, resets_at: new Date(NOW + 86_400_000).toISOString() },
        },
      },
      { id: ACCOUNT_B.id, label: ACCOUNT_B.label, usage: { five_hour: { utilization: 37, resets_at: null } } },
      { id: ACCOUNT_C.id, label: ACCOUNT_C.label, usage: { five_hour: { utilization: 50, resets_at: null } } },
    ]);
    await sweep([
      { id: ACCOUNT_A.id, label: ACCOUNT_A.label, usage: null },
      { id: ACCOUNT_B.id, label: ACCOUNT_B.label, usage: { five_hour: { utilization: 40, resets_at: null } } },
      { id: 'cred_new', label: 'New', usage: null },
    ]);
    const list = await request(app).get('/api/openchamber/limit-failover/accounts?providerID=anthropic').expect(200);
    const byId = Object.fromEntries(list.body.accounts.map((account) => [account.id, account]));
    // The kept usage drops the window that reset since it was read.
    expect(byId[ACCOUNT_A.id].usage.windows['5h']).toBeUndefined();
    expect(byId[ACCOUNT_A.id].usage.windows['7d'].usedPercent).toBe(12);
    expect(byId[ACCOUNT_B.id].usage.windows['5h'].usedPercent).toBe(40);
    expect(byId.cred_new).toMatchObject({ label: 'New', usage: null });
    expect(byId[ACCOUNT_C.id]).toBeUndefined();
  });
});

describe('limit failover plugin', () => {
  const loadPlugin = async () => {
    const instanceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openchamber-limit-failover-'));
    temporaryDirectories.push(instanceDir);
    const runtime = createLimitFailoverRuntime({ fsPromises: fs, path, instanceDir, readSettings: async () => ({}), authorizeRequest: () => true });
    const directory = await runtime.materializePlugin();
    const manifest = JSON.parse(await fs.readFile(path.join(directory, 'package.json'), 'utf8'));
    expect(manifest.exports['.']).toBe('./index.js');
    const module = await import(`${pathToFileURL(path.join(directory, 'index.js')).href}?t=${Date.now()}`);
    return module.default;
  };

  const SECRETS = { [ACCOUNT_A.id]: 'secret-a', [ACCOUNT_B.id]: 'secret-b' };

  const createContext = ({ providerID = 'anthropic', integrationID = 'anthropic' } = {}) => {
    const hooks = {};
    const hookOptions = {};
    return {
      hooks,
      hookOptions,
      ctx: {
        session: {
          hook: vi.fn(async (name, callback, options) => { hooks[name] = callback; hookOptions[name] = options; }),
          switchModel: vi.fn(async () => undefined),
          get: vi.fn(async () => ({ metadata: {} })),
        },
        provider: { get: vi.fn(async () => ({ location: {}, data: { id: providerID, integrationID } })) },
        integration: {
          get: vi.fn(async (input) => ({
            location: {},
            data: {
              id: input.integrationID,
              connections: input.integrationID === integrationID
                ? [{ type: 'env', name: 'ANTHROPIC_API_KEY' }, { type: 'credential', ...ACCOUNT_A }, { type: 'credential', ...ACCOUNT_B }]
                : [],
            },
          })),
          connection: {
            active: vi.fn(async () => ({ type: 'credential', ...ACCOUNT_A })),
            // A Claude account is an OAuth sign-in; the Console accounts here are keys.
            resolve: vi.fn(async (connection) => (integrationID === 'anthropic'
              ? { type: 'oauth', access: `token-${connection.id}`, refresh: 'refresh', expires: 0 }
              : { type: 'key', key: SECRETS[connection.id] })),
          },
        },
        credential: { activate: vi.fn(async () => undefined) },
      },
    };
  };

  // OpenCode Go served by a Console account: its requests carry the account's secret to the Console's gateway.
  const consoleContext = () => createContext({ providerID: 'opencode-go', integrationID: 'opencode' });

  const modelRequest = () => ({
    sessionID: 'ses_1',
    model: { providerID: 'opencode-go', id: 'glm' },
    request: new Request('https://gateway.example.test/v1/messages', {
      method: 'POST',
      headers: { authorization: 'Bearer secret-a', 'x-api-key': 'secret-a', 'x-client': 'openchamber' },
    }),
  });

  const goLimit = () => retryEvent('provider.go-limit', { providerID: 'opencode-go', id: 'glm' });

  const useAccountB = (ticket, resetAt = Date.now() + 3_600_000) => vi.fn(async () => new Response(JSON.stringify({
    action: 'use-credential', credentialID: ACCOUNT_B.id, resetAt, ticket,
  })));

  const retryEvent = (type = 'provider.quota', model = { providerID: 'anthropic', id: 'claude-opus' }) => ({
    sessionID: 'ses_1',
    agent: 'build',
    model,
    error: { type, message: 'usage limit', response: { body: '{}' }, retryAfterMs: 90_000 },
    attempt: 2,
    decision: { retry: false },
  });

  const withCallbackEnv = async (run) => {
    const saved = { url: process.env.OPENCHAMBER_AGENT_TOOL_URL, token: process.env.OPENCHAMBER_AGENT_TOOL_TOKEN };
    process.env.OPENCHAMBER_AGENT_TOOL_URL = 'http://127.0.0.1:4100/api/openchamber/agent-tool';
    process.env.OPENCHAMBER_AGENT_TOOL_TOKEN = 'token';
    try {
      await run();
    } finally {
      for (const [key, value] of [['OPENCHAMBER_AGENT_TOOL_URL', saved.url], ['OPENCHAMBER_AGENT_TOOL_TOKEN', saved.token]]) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      vi.unstubAllGlobals();
    }
  };

  it('reports the failure with the stored accounts and activates the account the server names', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = createContext();
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({ action: 'use-credential', credentialID: ACCOUNT_B.id, ticket: 't1' })));
      vi.stubGlobal('fetch', fetchMock);
      const event = retryEvent();
      await hooks.retry(event);

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('http://127.0.0.1:4100/api/openchamber/limit-failover');
      expect(init.headers.authorization).toBe('Bearer token');
      expect(JSON.parse(init.body)).toMatchObject({
        sessionID: 'ses_1',
        providerID: 'anthropic',
        modelID: 'claude-opus',
        error: { type: 'provider.quota', body: '{}', retryAfterMs: 90_000 },
        proposed: { retry: false },
        credentials: [ACCOUNT_A, ACCOUNT_B],
        activeCredentialID: ACCOUNT_A.id,
      });
      expect(ctx.credential.activate).toHaveBeenCalledWith({ credentialID: ACCOUNT_B.id });
      expect(event.decision).toEqual({ retry: true, delay: 0 });
      const [settleUrl, settleInit] = fetchMock.mock.calls[1];
      expect(settleUrl).toBe('http://127.0.0.1:4100/api/openchamber/limit-failover/settle');
      expect(JSON.parse(settleInit.body)).toEqual({ ticket: 't1', applied: true, borrowed: false });
    });
  });

  it('reports a switch that failed and keeps OpenCode\'s decision', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = createContext();
    ctx.credential.activate.mockRejectedValueOnce(new Error('credential removed'));
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({ action: 'use-credential', credentialID: ACCOUNT_B.id, ticket: 't2' })));
      vi.stubGlobal('fetch', fetchMock);
      const event = retryEvent();
      await hooks.retry(event);
      expect(event.decision).toEqual({ retry: false });
      expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ ticket: 't2', applied: false, borrowed: false });
    });
  });

  it('leaves an account another writer switched to after the report, and retries on it', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = createContext();
    // The failure was read on A; by the time the answer arrives an extension switched to B.
    ctx.integration.connection.active
      .mockResolvedValueOnce({ type: 'credential', ...ACCOUNT_A })
      .mockResolvedValueOnce({ type: 'credential', ...ACCOUNT_B });
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({ action: 'use-credential', credentialID: ACCOUNT_B.id, ticket: 't3' })));
      vi.stubGlobal('fetch', fetchMock);
      const event = retryEvent();
      await hooks.retry(event);
      expect(ctx.credential.activate).not.toHaveBeenCalled();
      expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ ticket: 't3', applied: false, borrowed: false });
      expect(event.decision).toEqual({ retry: true, delay: 0 });
    });
  });

  it('writes no account once its hold on account writes may have run out', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = createContext();
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      const startedAt = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValueOnce(startedAt).mockReturnValue(startedAt + 10_000);
      try {
        const fetchMock = vi.fn(async () => new Response(JSON.stringify({ action: 'use-credential', credentialID: ACCOUNT_B.id, ticket: 't4' })));
        vi.stubGlobal('fetch', fetchMock);
        const event = retryEvent();
        await hooks.retry(event);
        expect(ctx.credential.activate).not.toHaveBeenCalled();
        expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ ticket: 't4', applied: false, borrowed: false });
        expect(event.decision).toEqual({ retry: false });
      } finally {
        clock.mockRestore();
      }
    });
  });

  it('borrows the account the server names for a Console provider, and leaves the active one active', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks, hookOptions } = consoleContext();
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      const fetchMock = useAccountB('b1');
      vi.stubGlobal('fetch', fetchMock);
      const event = goLimit();
      await hooks.retry(event);

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('http://127.0.0.1:4100/api/openchamber/limit-failover');
      expect(init.headers.authorization).toBe('Bearer token');
      expect(JSON.parse(init.body)).toMatchObject({
        providerID: 'opencode-go',
        credentials: [ACCOUNT_A, ACCOUNT_B],
        activeCredentialID: ACCOUNT_A.id,
      });
      expect(ctx.credential.activate).not.toHaveBeenCalled();
      expect(event.decision).toEqual({ retry: true, delay: 0 });
      const [settleUrl, settleInit] = fetchMock.mock.calls[1];
      expect(settleUrl).toBe('http://127.0.0.1:4100/api/openchamber/limit-failover/settle');
      expect(JSON.parse(settleInit.body)).toEqual({ ticket: 'b1', applied: true, borrowed: true });

      // The active account stays A; the request carries B's secret wherever A's stood.
      expect(hookOptions['http.request']).toEqual({ providerID: 'opencode-go' });
      const sent = modelRequest();
      await hooks['http.request'](sent);
      expect(sent.request.headers.get('authorization')).toBe('Bearer secret-b');
      expect(sent.request.headers.get('x-api-key')).toBe('secret-b');
      expect(sent.request.headers.get('x-client')).toBe('openchamber');

      // A failure of that request is B's, and one hook serves every later borrow.
      await hooks.retry(goLimit());
      expect(JSON.parse(fetchMock.mock.calls[2][1].body).activeCredentialID).toBe(ACCOUNT_B.id);
      expect(ctx.session.hook.mock.calls.filter(([name, , options]) => name === 'http.request' && options?.providerID === 'opencode-go')).toHaveLength(1);
    });
  });

  it('goes back to the active account once its limit has reset', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = consoleContext();
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      const resetAt = Date.now() + 60_000;
      const fetchMock = useAccountB('t6', resetAt);
      vi.stubGlobal('fetch', fetchMock);
      await hooks.retry(goLimit());
      const clock = vi.spyOn(Date, 'now').mockReturnValue(resetAt + 1);
      try {
        const sent = modelRequest();
        await hooks['http.request'](sent);
        expect(sent.request.headers.get('authorization')).toBe('Bearer secret-a');
        await hooks.retry(goLimit());
        expect(JSON.parse(fetchMock.mock.calls[2][1].body).activeCredentialID).toBe(ACCOUNT_A.id);
      } finally {
        clock.mockRestore();
      }
    });
  });

  it('sends requests with the account the user made active, whatever was borrowed before', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = consoleContext();
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      vi.stubGlobal('fetch', useAccountB('t7'));
      await hooks.retry(goLimit());
      ctx.integration.connection.active.mockResolvedValue({ type: 'credential', ...ACCOUNT_B });
      const sent = modelRequest();
      await hooks['http.request'](sent);
      expect(sent.request.headers.get('authorization')).toBe('Bearer secret-a');
    });
  });

  it('goes back to the active account when the borrowed one runs out too, and ends the turn on it', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = consoleContext();
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      const answers = [{ action: 'use-credential', credentialID: ACCOUNT_B.id, resetAt: Date.now() + 3_600_000, ticket: 'b11' }, { settled: true }, { action: 'none', exhausted: true }];
      const fetchMock = vi.fn(async () => new Response(JSON.stringify(answers.shift())));
      vi.stubGlobal('fetch', fetchMock);
      await hooks.retry(goLimit());

      // B's request failed too, and the server has no other account or model to offer.
      const borrowedFailure = goLimit();
      await hooks.retry(borrowedFailure);
      expect(JSON.parse(fetchMock.mock.calls[2][1].body).activeCredentialID).toBe(ACCOUNT_B.id);
      expect(borrowedFailure.decision).toEqual({ retry: true, delay: 0 });
      const sent = modelRequest();
      await hooks['http.request'](sent);
      expect(sent.request.headers.get('authorization')).toBe('Bearer secret-a');
    });
  });

  it('keeps borrowing through a short throttle of the borrowed account', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = consoleContext();
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      const answers = [{ action: 'use-credential', credentialID: ACCOUNT_B.id, resetAt: Date.now() + 3_600_000, ticket: 'b12' }, { settled: true }, { action: 'none' }];
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(answers.shift()))));
      await hooks.retry(goLimit());

      const throttled = { ...retryEvent('provider.rate-limit', { providerID: 'opencode-go', id: 'glm' }), decision: { retry: true, delay: 4_000 } };
      await hooks.retry(throttled);
      expect(throttled.decision).toEqual({ retry: true, delay: 4_000 });
      const sent = modelRequest();
      await hooks['http.request'](sent);
      expect(sent.request.headers.get('authorization')).toBe('Bearer secret-b');
    });
  });

  it('reports a borrow that failed and keeps OpenCode\'s decision', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = consoleContext();
    await plugin.setup(ctx);
    ctx.session.hook.mockRejectedValueOnce(new Error('hooks closed'));
    await withCallbackEnv(async () => {
      const fetchMock = useAccountB('b2');
      vi.stubGlobal('fetch', fetchMock);
      const event = goLimit();
      await hooks.retry(event);
      expect(event.decision).toEqual({ retry: false });
      expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ ticket: 'b2', applied: false, borrowed: false });
    });
  });

  it('leaves an account the user made active after the report, and retries on it', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = consoleContext();
    // The failure was read on A; by the time the answer arrives the user switched to B.
    ctx.integration.connection.active
      .mockResolvedValueOnce({ type: 'credential', ...ACCOUNT_A })
      .mockResolvedValueOnce({ type: 'credential', ...ACCOUNT_B });
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      const fetchMock = useAccountB('b3');
      vi.stubGlobal('fetch', fetchMock);
      const event = goLimit();
      await hooks.retry(event);
      expect(ctx.session.hook.mock.calls.some(([name, , options]) => name === 'http.request' && options?.providerID === 'opencode-go')).toBe(false);
      expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ ticket: 'b3', applied: false, borrowed: false });
      expect(event.decision).toEqual({ retry: true, delay: 0 });
    });
  });

  it('offers a Go key still stored under Go\'s own integration, and borrows it like a Console account', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = consoleContext();
    const strandedKey = { id: 'cred_go', label: 'Go key' };
    ctx.integration.get.mockImplementation(async ({ integrationID }) => ({
      location: {},
      data: integrationID === 'opencode-go'
        ? { id: 'opencode-go', connections: [{ type: 'credential', ...strandedKey }] }
        : { id: 'opencode', connections: [{ type: 'credential', ...ACCOUNT_A }] },
    }));
    ctx.integration.connection.resolve.mockImplementation(async (connection) => (
      connection.id === strandedKey.id ? { type: 'key', key: 'go-secret' } : { type: 'oauth', access: 'secret-a', metadata: { server: 'https://opencode.ai/console' } }
    ));
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({
        action: 'use-credential', credentialID: strandedKey.id, resetAt: Date.now() + 3_600_000, ticket: 'b9',
      })));
      vi.stubGlobal('fetch', fetchMock);
      await hooks.retry(goLimit());
      expect(JSON.parse(fetchMock.mock.calls[0][1].body).credentials).toEqual([ACCOUNT_A, strandedKey]);
      const sent = modelRequest();
      await hooks['http.request'](sent);
      expect(sent.request.headers.get('authorization')).toBe('Bearer go-secret');
    });
  });

  it('sends a borrowed account with its own workspace, never the active account\'s', async () => {
    const signIn = (access, orgID) => ({ type: 'oauth', access, metadata: { orgID } });
    const key = (secret) => ({ type: 'key', key: secret });
    for (const { active, borrowed, sentWith, expected } of [
      // The Console's config adds the active sign-in's workspace to every model request.
      { active: signIn('secret-a', 'org_a'), borrowed: key('secret-b'), sentWith: 'org_a', expected: null },
      { active: signIn('secret-a', 'org_a'), borrowed: signIn('secret-b', 'org_b'), sentWith: 'org_a', expected: 'org_b' },
      // An active key sends no workspace; a borrowed sign-in still names its own.
      { active: key('secret-a'), borrowed: signIn('secret-b', 'org_b'), sentWith: null, expected: 'org_b' },
    ]) {
      const plugin = await loadPlugin();
      const { ctx, hooks } = consoleContext();
      ctx.integration.connection.resolve.mockImplementation(async (connection) => (connection.id === ACCOUNT_B.id ? borrowed : active));
      await plugin.setup(ctx);
      await withCallbackEnv(async () => {
        vi.stubGlobal('fetch', useAccountB('b10'));
        await hooks.retry(goLimit());
        const sent = modelRequest();
        if (sentWith) sent.request.headers.set('x-opencode-org-id', sentWith);
        await hooks['http.request'](sent);
        expect(sent.request.headers.get('authorization')).toBe('Bearer secret-b');
        expect(sent.request.headers.get('x-opencode-org-id')).toBe(expected);
        expect(sent.request.headers.get('x-client')).toBe('openchamber');
      });
    }
  });

  it('borrows nothing from an account of another Console, or one without a secret', async () => {
    for (const other of [{ type: 'key', key: 'secret-b', metadata: { server: 'https://console.example.test' } }, { type: 'external' }]) {
      const plugin = await loadPlugin();
      const { ctx, hooks } = consoleContext();
      ctx.integration.connection.resolve.mockImplementation(async (connection) => (
        connection.id === ACCOUNT_B.id ? other : { type: 'oauth', access: 'secret-a', metadata: { server: 'https://opencode.ai/console' } }
      ));
      await plugin.setup(ctx);
      await withCallbackEnv(async () => {
        const fetchMock = useAccountB('t8');
        vi.stubGlobal('fetch', fetchMock);
        const event = goLimit();
        await hooks.retry(event);
        // No announcement, no borrow: the secret would reach a server its account never signed in to.
        expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ ticket: 't8', applied: false, borrowed: false });
        expect(event.decision).toEqual({ retry: false });
        expect(ctx.session.hook.mock.calls.some(([name, , options]) => name === 'http.request' && options?.providerID === 'opencode-go')).toBe(false);
      });
    }
  });

  it('does not move to the fallback model when another writer switched accounts after the report', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = createContext();
    ctx.integration.connection.active
      .mockResolvedValueOnce({ type: 'credential', ...ACCOUNT_A })
      .mockResolvedValueOnce({ type: 'credential', ...ACCOUNT_B });
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({ action: 'switch-model', model: { providerID: 'openai', id: 'gpt-5.6' }, ticket: 't5' })));
      vi.stubGlobal('fetch', fetchMock);
      const event = retryEvent();
      await hooks.retry(event);
      expect(ctx.session.switchModel).not.toHaveBeenCalled();
      expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ ticket: 't5', applied: false, borrowed: false });
      expect(event.decision).toEqual({ retry: true, delay: 0 });
    });
  });

  it('keeps OpenCode\'s decision and writes nothing when OpenChamber is not running', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = createContext();
    await plugin.setup(ctx);
    const fetchMock = vi.fn(async () => { throw new TypeError('fetch failed'); });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('OPENCHAMBER_AGENT_TOOL_URL', undefined);
    vi.stubEnv('OPENCHAMBER_AGENT_TOOL_TOKEN', undefined);
    try {
      // OpenCode run on its own (CLI, TUI) has no callback address.
      const alone = retryEvent();
      await hooks.retry(alone);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(alone.decision).toEqual({ retry: false });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
    // An address left from a server that has since stopped.
    await withCallbackEnv(async () => {
      vi.stubGlobal('fetch', fetchMock);
      const stopped = retryEvent();
      await hooks.retry(stopped);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(stopped.decision).toEqual({ retry: false });
    });
    expect(ctx.credential.activate).not.toHaveBeenCalled();
  });

  it('switches the session model when told to', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = createContext();
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ action: 'switch-model', model: { providerID: 'openai', id: 'gpt-5.6' } }))));
      const event = retryEvent();
      await hooks.retry(event);
      expect(ctx.session.switchModel).toHaveBeenCalledWith({ sessionID: 'ses_1', model: { providerID: 'openai', id: 'gpt-5.6' } });
      expect(event.decision).toEqual({ retry: true, delay: 0 });
    });
  });

  it.each([{ poolId: 'pool_1' }, { roundId: 'wf_1' }])('keeps a worker on the explicitly approved model: %j', async (openchamber) => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = createContext();
    ctx.session.get.mockResolvedValue({ metadata: { openchamber } });
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ action: 'switch-model', model: { providerID: 'other', id: 'fallback' } }))));
      const event = retryEvent();
      await hooks.retry(event);
      expect(ctx.session.switchModel).not.toHaveBeenCalled();
      expect(event.decision).toEqual({ retry: false });
    });
  });

  const opus = { providerID: 'anthropic', id: 'claude-opus' };
  const haiku = { providerID: 'anthropic', id: 'claude-haiku' };
  const auto = { providerID: 'github-copilot', id: 'auto' };
  const routed = { providerID: 'github-copilot', id: 'gpt-5.6' };
  const fallbackModel = { providerID: 'openai', id: 'gpt-5.6' };

  // The retry hook on a failed request, told to move the session to the fallback model.
  const refused = async ({ kind, own, failed = opus, sessionModel, attempt = 2 }, assert) => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = createContext();
    ctx.session.get.mockResolvedValue({ data: { model: own } });
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({ action: 'switch-model', model: fallbackModel, ticket: 's1' })));
      vi.stubGlobal('fetch', fetchMock);
      const event = { ...retryEvent('provider.quota', failed), attempt, ...(kind && { kind }), ...(sessionModel && { sessionModel }) };
      await hooks.retry(event);
      assert({ ctx, event, settled: JSON.parse(fetchMock.mock.calls[1][1].body) });
    });
  };

  it.each([
    ['a summary model of another provider', { own: opus, sessionModel: opus, failed: { providerID: 'openrouter', id: 'claude-opus' } }],
    ['a summary model of the same provider', { own: opus, sessionModel: opus, failed: haiku }],
    ['a router set as the summary model', { own: opus, sessionModel: opus, failed: routed }],
    ['a separate summary model in a routed session', { own: auto, sessionModel: routed, failed: haiku }],
    ['a separate summary model in a session without a stored model', { sessionModel: opus, failed: haiku }],
    ['a session already on the fallback model', { own: { ...fallbackModel, variant: 'high' }, sessionModel: opus }],
  ])('neither moves nor resends for a summary: %s', async (_, request) => {
    await refused({ kind: 'compaction', ...request }, ({ ctx, event, settled }) => {
      expect(ctx.session.switchModel).not.toHaveBeenCalled();
      expect(event.decision).toEqual({ retry: false });
      expect(settled).toEqual({ ticket: 's1', applied: false, borrowed: false });
    });
  });

  it.each([
    ["the session's own model", { own: opus, sessionModel: opus }],
    ['its own model with another variant', { own: { ...opus, variant: 'high' }, sessionModel: { ...opus, variant: 'high' } }],
    ["a routed session's model, also when the set summary model is unavailable", { own: auto, sessionModel: routed, failed: routed }],
    ['no stored model', { sessionModel: opus }],
  ])('moves the session without resending the summary: %s', async (_, request) => {
    await refused({ kind: 'compaction', ...request }, ({ ctx, event, settled }) => {
      expect(ctx.session.switchModel).toHaveBeenCalledWith({ sessionID: 'ses_1', model: fallbackModel });
      expect(event.decision).toEqual({ retry: false });
      expect(settled).toEqual({ ticket: 's1', applied: true, borrowed: false });
    });
  });

  it.each([
    ['a turn', { kind: 'primary', own: opus }],
    ['a routed turn', { kind: 'primary', own: auto, failed: routed }],
    ['no request kind, a separate summary model', { own: opus, failed: haiku }],
    ['no request kind, the session already on the fallback model', { own: fallbackModel, attempt: 5 }],
  ])('moves the session and retries: %s', async (_, request) => {
    await refused(request, ({ ctx, event, settled }) => {
      expect(ctx.session.switchModel).toHaveBeenCalledWith({ sessionID: 'ses_1', model: fallbackModel });
      expect(event.decision).toEqual({ retry: true, delay: 0 });
      expect(settled).toEqual({ ticket: 's1', applied: true, borrowed: false });
    });
  });

  it.each([2, 5])('sends a stale turn again on the fallback model without a second move, at attempt %i', async (attempt) => {
    await refused({ kind: 'primary', own: fallbackModel, attempt }, ({ ctx, event, settled }) => {
      expect(ctx.session.switchModel).not.toHaveBeenCalled();
      expect(event.decision).toEqual({ retry: true, delay: 0 });
      expect(settled).toEqual({ ticket: 's1', applied: false, borrowed: false });
    });
  });

  it("moves and announces once for a summary by the session's own model, while OpenCode keeps retrying it", async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = createContext();
    let own = opus;
    ctx.session.get.mockImplementation(async () => ({ data: { model: own } }));
    ctx.session.switchModel.mockImplementation(async ({ model }) => { own = model; });
    await plugin.setup(ctx);
    const { runtime, broadcastUiEvent } = createRuntime({ settings: { fallbackModel: 'openai/gpt-5.6' } });
    await withCallbackEnv(async () => {
      vi.stubGlobal('fetch', vi.fn(async (url, init) => {
        const body = JSON.parse(init.body);
        return new Response(JSON.stringify(url.endsWith('/settle') ? runtime.settle(body.ticket, body.applied, body.borrowed) : await runtime.decide(body)));
      }));
      for (let attempt = 2; attempt <= 5; attempt += 1) {
        const event = { ...retryEvent('provider.rate-limit'), kind: 'compaction', sessionModel: opus, attempt, decision: { retry: true, delay: 90_000 } };
        await hooks.retry(event);
        expect(event.decision).toEqual({ retry: true, delay: 90_000 });
      }
    });
    expect(ctx.session.switchModel).toHaveBeenCalledTimes(1);
    expect(broadcastUiEvent).toHaveBeenCalledTimes(1);
  });

  // A real runtime behind the plugin, with three accounts of one provider and the active one tracked.
  const withThreeAccounts = async (run) => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = createContext();
    const accounts = [ACCOUNT_A, ACCOUNT_B, ACCOUNT_C];
    let active = ACCOUNT_A.id;
    ctx.integration.get.mockResolvedValue({ data: { id: 'anthropic', connections: accounts.map((account) => ({ type: 'credential', ...account })) } });
    ctx.integration.connection.active.mockImplementation(async () => ({ type: 'credential', id: active }));
    ctx.credential.activate.mockImplementation(async ({ credentialID }) => { active = credentialID; });
    await plugin.setup(ctx);
    const { runtime } = createRuntime();
    const blamed = [];
    await withCallbackEnv(async () => {
      vi.stubGlobal('fetch', vi.fn(async (url, init) => {
        const body = JSON.parse(init.body);
        if (url.endsWith('/settle')) return new Response(JSON.stringify(runtime.settle(body.ticket, body.applied, body.borrowed)));
        if (url.endsWith('/usage')) return new Response(JSON.stringify({ stored: true }));
        blamed.push(body.activeCredentialID);
        return new Response(JSON.stringify(await runtime.decide(body)));
      }));
      const refuse = async (overrides) => {
        const event = { ...retryEvent('provider.rate-limit'), attempt: 2, decision: { retry: true, delay: 90_000 }, ...overrides };
        await hooks.retry(event);
        return event.decision;
      };
      await run({ refuse, blamed, runtime, active: () => active });
    });
  };

  it('blames only the account a summary was built with, however often OpenCode sends it again', async () => {
    await withThreeAccounts(async ({ refuse, blamed, active }) => {
      for (let attempt = 2; attempt <= 11; attempt += 1) {
        expect(await refuse({ kind: 'compaction', attempt })).toEqual({ retry: true, delay: 90_000 });
      }
      expect(blamed).toEqual([ACCOUNT_A.id]);
      expect(active()).toBe(ACCOUNT_B.id);

      // The next turn runs on account two. When that one is refused, account three is still there.
      expect(await refuse({ kind: 'primary', sessionID: 'ses_2' })).toEqual({ retry: true, delay: 0 });
      expect(await refuse({ kind: 'primary', sessionID: 'ses_2', attempt: 3 })).toEqual({ retry: true, delay: 0 });
      expect(active()).toBe(ACCOUNT_C.id);
    });
  });

  it('counts the refusal of a new summary against the account it was built with', async () => {
    await withThreeAccounts(async ({ refuse, blamed, active }) => {
      await refuse({ kind: 'compaction', attempt: 2 });
      await refuse({ kind: 'compaction', attempt: 3 });
      await refuse({ kind: 'compaction', attempt: 2 });
      expect(blamed).toEqual([ACCOUNT_A.id, ACCOUNT_B.id]);
      expect(active()).toBe(ACCOUNT_C.id);
    });
  });

  it('does not resend a summary that OpenCode gives up on, and judges the next one anew', async () => {
    await withThreeAccounts(async ({ refuse, active }) => {
      const limit = { kind: 'compaction', error: { type: 'provider.quota', message: 'usage limit' }, decision: { retry: false } };
      expect(await refuse(limit)).toEqual({ retry: false });
      expect(active()).toBe(ACCOUNT_B.id);
      expect(await refuse({ ...limit, attempt: 3 })).toEqual({ retry: false });
      expect(active()).toBe(ACCOUNT_C.id);
    });
  });

  it('leaves the account another session moved to alone when an older summary is refused', async () => {
    await withThreeAccounts(async ({ refuse, active }) => {
      await refuse({ kind: 'primary', sessionID: 'ses_2' });
      expect(active()).toBe(ACCOUNT_B.id);
      for (let attempt = 2; attempt <= 4; attempt += 1) {
        expect(await refuse({ kind: 'compaction', attempt })).toEqual({ retry: true, delay: 90_000 });
      }
      expect(active()).toBe(ACCOUNT_B.id);
    });
  });

  it("keeps OpenCode's decision for other errors, a 'none' answer, or a failed call", async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = createContext();
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({ action: 'none' })));
      vi.stubGlobal('fetch', fetchMock);
      const other = retryEvent('provider.internal');
      await hooks.retry(other);
      expect(fetchMock).not.toHaveBeenCalled();

      await hooks.retry(retryEvent('provider.free-limit'));
      expect(JSON.parse(fetchMock.mock.calls[0][1].body).error.type).toBe('provider.free-limit');
      await hooks.retry(retryEvent('provider.model-budget-limit'));
      expect(JSON.parse(fetchMock.mock.calls[1][1].body).error.type).toBe('provider.model-budget-limit');
      await hooks.retry(retryEvent('provider.go-limit'));
      expect(JSON.parse(fetchMock.mock.calls[2][1].body).error.type).toBe('provider.go-limit');
      await hooks.retry(retryEvent('provider.chatgpt-limit'));
      expect(JSON.parse(fetchMock.mock.calls[3][1].body).error.type).toBe('provider.chatgpt-limit');

      const none = retryEvent();
      await hooks.retry(none);
      expect(none.decision).toEqual({ retry: false });

      fetchMock.mockRejectedValueOnce(new Error('offline'));
      const failed = retryEvent();
      await hooks.retry(failed);
      expect(failed.decision).toEqual({ retry: false });
      expect(ctx.credential.activate).not.toHaveBeenCalled();
    });
  });

  it('waits the delay the server names instead of stopping', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = createContext();
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ action: 'wait', delay: 3_600_000 }))));
      const event = retryEvent();
      await hooks.retry(event);
      expect(event.decision).toEqual({ retry: true, delay: 3_600_000 });
      expect(ctx.credential.activate).not.toHaveBeenCalled();
    });
  });

  it('ends the turn without retrying when the server says a fixed session failed', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = createContext();
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ action: 'fail' }))));
      const event = retryEvent();
      await hooks.retry(event);
      expect(event.decision).toEqual({ retry: false });
      expect(ctx.credential.activate).not.toHaveBeenCalled();
      expect(ctx.session.switchModel).not.toHaveBeenCalled();
    });
  });

  it('activates the account the server names when a turn starts', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = createContext();
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({ activate: ACCOUNT_B.id })));
      vi.stubGlobal('fetch', fetchMock);
      await hooks.prompt({ sessionID: 'ses_1', messageID: 'msg_1', prompt: { text: 'hi' }, delivery: 'queue' });
      expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:4100/api/openchamber/limit-failover/session-account');
      expect(ctx.credential.activate).toHaveBeenCalledWith({ credentialID: ACCOUNT_B.id });
      // A server that names no account leaves the active one alone.
      ctx.credential.activate.mockClear();
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ activate: null }))));
      await hooks.prompt({ sessionID: 'ses_1', messageID: 'msg_2', prompt: { text: 'hi' }, delivery: 'queue' });
      expect(ctx.credential.activate).not.toHaveBeenCalled();
    });
  });

  it('sends a pinned session summary again at once, and still reports its next refusal', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = createContext();
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({ action: 'retry', resigned: true })));
      vi.stubGlobal('fetch', fetchMock);
      for (const attempt of [2, 3]) {
        const event = { ...retryEvent('provider.rate-limit'), kind: 'compaction', attempt, decision: { retry: false } };
        await hooks.retry(event);
        expect(event.decision).toEqual({ retry: true, delay: 0 });
      }
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  it('signs a pinned session request with its own account, on the same request object', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = createContext();
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      let answer = { credentialID: ACCOUNT_B.id, strict: true };
      const fetchMock = vi.fn(async (url) => new Response(JSON.stringify(
        String(url).endsWith('/request-account') ? answer : { action: 'fail' },
      )));
      vi.stubGlobal('fetch', fetchMock);
      const httpEvent = () => ({
        sessionID: 'ses_1',
        agent: 'build',
        model: { providerID: 'anthropic', id: 'claude-opus' },
        kind: 'primary',
        request: new Request('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { authorization: 'Bearer token-cred_a' } }),
      });

      const pinned = httpEvent();
      const original = pinned.request;
      await hooks['http.request'](pinned);
      expect(pinned.request).toBe(original);
      expect(pinned.request.headers.get('authorization')).toBe('Bearer token-cred_b');
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
        sessionID: 'ses_1', providerID: 'anthropic', modelID: 'claude-opus', activeCredentialID: ACCOUNT_A.id,
      });
      // The failure that follows names the account the request went out on.
      await hooks.retry(retryEvent());
      expect(JSON.parse(fetchMock.mock.calls[1][1].body).usedCredentialID).toBe(ACCOUNT_B.id);

      // A global session's request keeps the active account.
      answer = { credentialID: null, strict: false };
      const global = httpEvent();
      await hooks['http.request'](global);
      expect(global.request.headers.get('authorization')).toBe('Bearer token-cred_a');
      await hooks.retry(retryEvent());
      expect(JSON.parse(fetchMock.mock.calls[3][1].body).usedCredentialID).toBeUndefined();

      // A fixed account that cannot sign stops the request instead of using another account.
      ctx.integration.connection.resolve.mockResolvedValueOnce({ type: 'api', key: 'k' });
      answer = { credentialID: ACCOUNT_B.id, strict: true };
      await expect(hooks['http.request'](httpEvent())).rejects.toThrow(/fixed to/);
      // So does a fixed session when the server cannot be asked.
      fetchMock.mockRejectedValueOnce(new Error('offline'));
      await expect(hooks['http.request'](httpEvent())).rejects.toThrow(/fixed to/);
      ctx.integration.connection.resolve.mockResolvedValueOnce(undefined);
      answer = { credentialID: ACCOUNT_B.id, strict: false };
      const preferred = httpEvent();
      await hooks['http.request'](preferred);
      expect(preferred.request.headers.get('authorization')).toBe('Bearer token-cred_a');
    });
  });

  it('attaches the captured anthropic headers of the 429 to the report', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = createContext();
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({ action: 'none' })));
      vi.stubGlobal('fetch', fetchMock);
      await hooks['http.response']({
        sessionID: 'ses_1',
        agent: 'build',
        model: { providerID: 'anthropic', id: 'claude-fable-5-2' },
        kind: 'primary',
        request: new Request('https://api.anthropic.com/v1/messages', { method: 'POST' }),
        response: new Response('{"type":"error"}', {
          status: 429,
          headers: {
            'content-type': 'application/json',
            'anthropic-ratelimit-unified-status': 'rejected',
            'anthropic-ratelimit-unified-reset': String(Math.floor((NOW + 3_600_000) / 1000)),
            'anthropic-ratelimit-unified-representative-claim': 'seven_day_fable',
          },
        }),
      });
      // A response of another provider or status is not captured.
      await hooks['http.response']({
        sessionID: 'ses_1',
        agent: 'build',
        model: { providerID: 'openai', id: 'gpt-5.6' },
        kind: 'primary',
        request: new Request('https://api.openai.com/v1/chat/completions', { method: 'POST' }),
        response: new Response('{}', { status: 429, headers: { 'anthropic-ratelimit-unified-status': 'rejected' } }),
      });
      await hooks.retry(retryEvent());
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body.captured).toMatchObject({ status: 'rejected', claim: 'seven_day_fable' });
      expect(body.captured.resetAt).toBe(NOW + 3_600_000);
      // The capture is consumed by the report that followed it.
      await hooks.retry(retryEvent());
      expect(JSON.parse(fetchMock.mock.calls[1][1].body).captured).toBeUndefined();
    });
  });

  it('sweeps each stored account plan usage after a switch settles', async () => {
    const plugin = await loadPlugin();
    const { ctx, hooks } = createContext();
    await plugin.setup(ctx);
    await withCallbackEnv(async () => {
      const fetchMock = vi.fn(async (url, init) => {
        if (String(url) === 'https://api.anthropic.com/api/oauth/usage') {
          // Anthropic rate-limits the usage read per account.
          if (init.headers.authorization === `Bearer token-${ACCOUNT_B.id}`) return new Response('{}', { status: 429 });
          return new Response(JSON.stringify({ five_hour: { utilization: 7, resets_at: null } }));
        }
        const body = init?.body ? JSON.parse(init.body) : {};
        if (String(url).endsWith('/limit-failover/usage')) return new Response(JSON.stringify({ stored: true }));
        return new Response(JSON.stringify({ action: 'use-credential', credentialID: ACCOUNT_B.id, resetAt: Date.now() + 3_600_000, ticket: 't9' }));
      });
      vi.stubGlobal('fetch', fetchMock);
      await hooks.retry(retryEvent());
      // The sweep runs after the switch settles, so wait for its report rather
      // than for a fixed delay.
      const deadline = Date.now() + 1_000;
      let post;
      while (Date.now() < deadline && post === undefined) {
        post = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/limit-failover/usage'));
        if (post === undefined) await new Promise((resolve) => { setTimeout(resolve, 10); });
      }
      expect(post).toBeDefined();
      expect(JSON.parse(post[1].body).accounts).toEqual([
        { ...ACCOUNT_A, usage: { five_hour: { utilization: 7, resets_at: null } } },
        { ...ACCOUNT_B, usage: null },
      ]);
      expect(post[1].headers.authorization).toBe('Bearer token');
      // Each account's token reads only its own usage and is sent nowhere else.
      expect(JSON.stringify(JSON.parse(post[1].body))).not.toContain('token-');
    });
  });
});
