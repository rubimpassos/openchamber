import { expect, it } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pageFixture, assertOriginatingAnswer } from './split-work-pages.test-support.js';
import { answerRenderedPage } from '../../../../ui/src/lib/renderPageAnswer';
import { digestMutationInput } from '../source-control/mutation-executor.js';

it('answers only the originating captured child page through the unchanged UI answer transport', async () => {
  const f = await pageFixture();
  await assertOriginatingAnswer(f);
});

it.each(['invalid', 'wrong call', 'revoked', 'archived', 'placement missing', 'Space unavailable', 'archived main'])(
  'keeps child and agent pages waiting when the answer has %s scope', async (change) => {
    const f = await pageFixture();
    const first = f.wait(f.first);
    const second = f.wait(f.second);
    const agent = f.wait(f.first, f.agentPages);
    const input = { sessionId: f.first.sessionId, callId: first.callId, summary: 'Add', data: { operation: 'add' } };
    switch (change) {
      case 'invalid': input.summary = ''; break;
      case 'wrong call': input.callId = 'call_other'; break;
      case 'revoked': await f.updateBot((bot) => ({ ...bot, projects: {} })); break;
      case 'archived': f.state.sessions.get(f.first.sessionId).time.archived = 1; break;
      case 'archived main': f.sessions.get(f.main.sessionId).time = { archived: 1 }; break;
      case 'placement missing':
        await fs.rm(path.join(f.dataDir, 'bots/work-space-placement',
          `${digestMutationInput({ rootSessionId: f.first.sessionId })}.json`));
        break;
      case 'Space unavailable': f.state.available = false; break;
      default: throw new Error(`Unexpected page case ${change}`);
    }

    await expect(answerRenderedPage(input)).rejects.toBeInstanceOf(Error);

    expect(first.owner.has(f.first.sessionId, first.callId)).toBe(true);
    expect(second.owner.has(f.second.sessionId, second.callId)).toBe(true);
    expect(agent.owner.has(f.first.sessionId, agent.callId)).toBe(true);
    expect(f.agentPageRequests).toEqual([]);
    expect(f.pageRequests).toHaveLength(change === 'wrong call' ? 1 : 0);
    if (change === 'wrong call') {
      const repeated = await f.request('/api/openchamber/render/answer', { directory: null, body: input });
      expect(repeated.status).toBe(404);
      expect(await repeated.json()).toEqual({ error: 'This page is no longer waiting for an answer' });
    }
  },
);

it('keeps ordinary decline and cancellation with the existing child wait owner', async () => {
  const f = await pageFixture();
  const first = f.wait(f.first);
  const second = f.wait(f.second);
  first.cancel();
  expect(await first.outcome).toMatchObject({ error: { statusCode: 499 } });
  const cancelled = await f.request('/api/openchamber/render/answer', { directory: null,
    body: { sessionId: f.first.sessionId, callId: first.callId, declined: true } });
  expect(cancelled.status).toBe(404);
  expect(await cancelled.json()).toEqual({ error: 'This page is no longer waiting for an answer' });
  expect(second.owner.has(f.second.sessionId, second.callId)).toBe(true);

  const response = await f.request('/api/openchamber/render/answer', { directory: null,
    body: { sessionId: f.second.sessionId, callId: second.callId, declined: true, directory: f.first.directory } });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ answered: false });
  expect(await second.outcome).toEqual({ value: { answered: false, reason: 'declined' } });
  expect(f.agentPageRequests).toEqual([]);
});

it('keeps owner authentication ahead of page admission and child settlement', async () => {
  const f = await pageFixture();
  const page = f.wait(f.first);

  const response = await f.request('/api/openchamber/render/answer', { directory: null, authenticated: false,
    body: { sessionId: f.first.sessionId, callId: page.callId, summary: 'Add', data: {} } });

  expect(response.status).toBe(401);
  expect(page.owner.has(f.first.sessionId, page.callId)).toBe(true);
  expect(f.pageRequests).toEqual([]);
  expect(f.agentPageRequests).toEqual([]);
});

it('retains the original agent page owner and ordinary late-answer status', async () => {
  const f = await pageFixture();
  const work = { sessionId: 'ses_ordinary_agent', directory: f.project.path };
  const page = f.wait(work, f.agentPages);
  const input = { sessionId: work.sessionId, callId: page.callId, summary: 'Subtract', data: { operation: 'subtract' } };

  await answerRenderedPage(input);

  expect(await page.outcome).toEqual({ value: { answered: true, summary: 'Subtract', data: { operation: 'subtract' } } });
  expect(f.pageRequests).toEqual([]);
  const repeated = await f.request('/api/openchamber/render/answer', { directory: null, body: input });
  expect(repeated.status).toBe(404);
  expect(await repeated.json()).toEqual({ error: 'This page is no longer waiting for an answer' });
});
