import { expect } from 'vitest';
import { fixture } from './split-main-http.test-support.js';
import { cleanups } from '../agent-server/bot-service-main.test-support.js';
import { configureRuntimeUrlResolver } from '../../../../ui/src/lib/runtime-url';
import { setRuntimeExtraHeaders } from '../../../../ui/src/lib/runtime-auth';
import { answerRenderedPage } from '../../../../ui/src/lib/renderPageAnswer';

export async function pageFixture({ frontDoorFactory } = {}) {
  const f = await fixture({ spaces: true, pageAnswers: true, frontDoorFactory });
  const open = async () => {
    const { outcome } = await f.start({ prompt: 'Explain the calculator addition choices' });
    await f.host.wakeMain(f.main.sessionId, { origin: 'agent', spaceId: null });
    await f.host.splitMain.drain();
    const { value, error } = await outcome;
    expect(error).toBeUndefined();
    expect(value.promptDispatched).toBe(true);
    return value;
  };
  const first = await open();
  f.state.spaces.splice(0, 1, structuredClone(f.space));
  Object.assign(f.space, { id: '123456abcdef', directory: '/spaces/123456abcdef/project' });
  f.state.spaces.push(f.space);
  const second = await open();
  await f.results.stop();
  configureRuntimeUrlResolver({ apiBaseUrl: f.origin });
  setRuntimeExtraHeaders({ cookie: f.cookie });
  cleanups.push(() => { configureRuntimeUrlResolver({}); setRuntimeExtraHeaders({}); });
  const wait = (work, owner = f.spacePages(work.spaceId), callId = 'call_calculator') => {
    const controller = new AbortController();
    const outcome = owner.wait({ sessionId: work.sessionId, callId, title: 'Choose a calculator operation',
      directory: work.directory, signal: controller.signal }).then((value) => ({ value }), (error) => ({ error }));
    cleanups.push(async () => { controller.abort(); await outcome; });
    return { outcome, owner, callId, cancel: () => controller.abort() };
  };
  return { ...f, first: { ...first, spaceId: 'abcdef123456' }, second: { ...second, spaceId: '123456abcdef' }, wait };
}

export async function assertOriginatingAnswer(f) {
  const first = f.wait(f.first);
  const second = f.wait(f.second);
  const agent = f.wait(f.first, f.agentPages);
  await answerRenderedPage({ sessionId: f.first.sessionId, callId: first.callId,
    summary: 'Add the numbers', data: { operation: 'add', left: 2, right: 3 } });
  expect(first.owner.has(f.first.sessionId, first.callId)).toBe(false);
  expect(second.owner.has(f.second.sessionId, second.callId)).toBe(true);
  expect(agent.owner.has(f.first.sessionId, agent.callId)).toBe(true);
  expect(f.pageRequests).toEqual([{ spaceId: f.first.spaceId, input: {
    sessionId: f.first.sessionId, callId: first.callId, summary: 'Add the numbers',
    data: { operation: 'add', left: 2, right: 3 },
  } }]);
  expect(f.agentPageRequests).toEqual([]);
  expect(await first.outcome).toEqual({ value: { answered: true, summary: 'Add the numbers',
    data: { operation: 'add', left: 2, right: 3 } } });
}
