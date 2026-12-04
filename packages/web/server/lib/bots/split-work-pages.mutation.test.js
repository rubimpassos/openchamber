import fs from 'node:fs/promises';
import { expect, it } from 'vitest';
import { pageFixture, assertOriginatingAnswer } from './split-work-pages.test-support.js';
import { cleanups } from '../agent-server/bot-service-main.test-support.js';
import { checkoutMutation } from '../agent-server/bot-service-native-checkout.test-support.js';
import { answerRenderedPage } from '../../../../ui/src/lib/renderPageAnswer';

async function bypassedRoute() {
  const directory = await fs.mkdtemp('/tmp/opencode/split-page-route-mutation-');
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true }));
  return checkoutMutation(directory, {
    module: './front-door.ts',
    from: "if (pageAnswers && req.method === 'POST' && url.pathname.toLowerCase() === '/api/openchamber/render/answer')",
    to: "if (pageAnswers && req.method === 'DISABLED' && url.pathname.toLowerCase() === '/api/openchamber/render/answer')",
  });
}

it('makes the exact-child assertion fail when page interception is removed from a disposable front door', async () => {
  const mutated = await bypassedRoute();
  const f = await pageFixture({ frontDoorFactory: mutated.createFrontDoor });

  await expect(assertOriginatingAnswer(f)).rejects.toThrow('expected true to be false');

  expect(f.pageRequests).toEqual([]);
  expect(f.agentPageRequests).toHaveLength(1);
});

it('loses the revoked-scope refusal when a disposable front door bypasses captured page admission', async () => {
  const mutated = await bypassedRoute();
  const f = await pageFixture({ frontDoorFactory: mutated.createFrontDoor });
  const child = f.wait(f.first);
  const agent = f.wait(f.first, f.agentPages);
  await f.updateBot((bot) => ({ ...bot, projects: {} }));
  const answering = answerRenderedPage({ sessionId: f.first.sessionId, callId: child.callId,
    summary: 'Add', data: { operation: 'add' } });

  await expect(expect(answering).rejects.toBeInstanceOf(Error)).rejects.toThrow('promise resolved');

  expect(await agent.outcome).toMatchObject({ value: { answered: true } });
  expect(child.owner.has(f.first.sessionId, child.callId)).toBe(true);
  expect(f.pageRequests).toEqual([]);
});
