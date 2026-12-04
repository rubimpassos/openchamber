import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { fixture } from './split-owner-agent.test-support.js';

afterEach(() => vi.useRealTimers());
const agent = { origin: 'agent', spaceId: null };

async function createWork(f) {
  const { outcome } = await f.start({ prompt: 'Calculate 2 + 3.', title: 'Calculator' });
  await f.owner.recover();
  await f.owner.drain();
  const reply = await outcome;
  expect(reply).toMatchObject({ value: { promptDispatched: true, resultDelivery: { status: 'pending' } } });
  if (!('value' in reply)) throw new TypeError('Expected acknowledged calculator work');
  return reply.value;
}
function finish(f) {
  f.state.active = {};
  f.state.messages = [
    { id: 'idle_calculated', type: 'idle', outcome: 'succeeded', time: { created: 20 } },
    { id: 'msg_calculator', type: 'assistant', content: [{ type: 'text', text: '2 + 3 = 5' }], time: { created: 19 } },
  ];
}
const event = (sessionID) => ({
  type: 'session.status', properties: { sessionID, status: { type: 'idle' } },
});

it.each([false, true])('registers acknowledged agent work under the held main lock and delivers once with archived=%s', async (archived) => {
  const f = await fixture({ integratedResults: true });
  const canonical = f.project.path;
  const alias = path.join(f.root, 'calculator-link');
  await fs.symlink(canonical, alias); f.project.path = alias;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const work = await createWork(f);
  expect(await f.work.read(work.sessionId)).toMatchObject({ directory: canonical, agent: { projectDirectory: alias } });
  expect(f.results.pending()).toMatchObject([{ sessionId: work.sessionId, parentSessionId: f.main.sessionId, afterIdleId: null }]);
  await f.owner.processPayload({ ...event(work.sessionId),
    properties: { sessionID: work.sessionId, status: { type: 'busy' } } }, agent);
  finish(f);
  f.sessions.get(work.sessionId).metadata.openchamber.kind = 'operator-child';
  f.sessions.get(work.sessionId).metadata.openchamber.parentID = f.main.sessionId;
  if (archived) f.sessions.get(f.main.sessionId).time = { archived: 99 };
  const delivered = Promise.withResolvers();
  f.controls.afterExecution = async (operation) => { if (operation === 'main-result-deliver') delivered.resolve(); };

  await f.owner.processPayload({ ...event(work.sessionId), origin: 'space', spaceId: 'abcdef123456' }, agent);
  await vi.advanceTimersByTimeAsync(500);
  await delivered.promise;
  await f.results.stop();

  expect(f.syntheticAttempts).toEqual([{ sessionId: f.main.sessionId, message: expect.objectContaining({
    text: expect.stringContaining('2 + 3 = 5'), resume: !archived,
    metadata: expect.objectContaining({ sessionID: work.sessionId, state: 'completed' }),
  }) }]);
  expect(f.results.pending()).toEqual([]);
  expect(f.state.resultReads).toEqual([{ sessionId: work.sessionId, directory: canonical, query: { limit: '50', order: 'desc' } }]);
  const permissions = f.state.prompts[0].permissions;
  expect(permissions.filter(({ action, effect }) =>
    effect === 'allow' && ['edit', 'apply_patch', 'shell'].includes(action))).toEqual([]);
  expect(f.state.prompts).toHaveLength(1);
});

const accessCases = [
  { name: 'work grant', revoke: (f) => { delete f.bot.projects.work; } },
  { name: 'setup grant', revoke: (f) => { delete f.bot.projects.selected; } },
  { name: 'unique registry', revoke: (f) => { f.projects.push({ ...f.project }); } },
  { name: 'registered path', revoke: (f) => { f.project.path = '/other/calculator'; } },
  { name: 'Space ownership', revoke: (f) => { f.state.spaces.add(f.state.prompts[0].sessionId); } },
];
it.each(accessCases)('keeps the result pending after losing $name without agent message reads or delivery', async ({ revoke }) => {
  const f = await fixture({ integratedResults: true });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const work = await createWork(f); finish(f); revoke(f);

  await vi.advanceTimersByTimeAsync(500);
  await f.results.stop();

  expect(f.results.pending()).toMatchObject([{ sessionId: work.sessionId, parentSessionId: f.main.sessionId }]);
  expect(f.syntheticAttempts).toEqual([]);
  expect(f.state.resultReads).toEqual([]);
});

it('restores a missed completion from the dedicated collector without prompting again', async () => {
  const f = await fixture({ integratedResults: true });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const work = await createWork(f);
  await f.owner.stop(); finish(f);
  const delivered = Promise.withResolvers();
  f.controls.afterExecution = async (operation) => { if (operation === 'main-result-deliver') delivered.resolve(); };

  await f.build().recover();
  await f.owner.drain();
  await vi.advanceTimersByTimeAsync(500);
  await delivered.promise;
  await f.results.stop();

  expect(f.syntheticAttempts).toHaveLength(1);
  expect(f.syntheticAttempts[0].message.metadata.sessionID).toBe(work.sessionId);
  expect(f.state.prompts).toHaveLength(1);
  expect(f.results.pending()).toEqual([]);
});

it('preserves the result message ID across a lost delivery response and restart', async () => {
  const f = await fixture({ integratedResults: true });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const work = await createWork(f); finish(f); f.controls.dropSynthetic = true;
  const attempted = Promise.withResolvers();
  const execute = f.controls.reply;
  if (!execute) throw new TypeError('Expected the native execution fixture');
  f.controls.reply = async (operation, input) => {
    try { return await execute(operation, input); }
    finally { if (operation === 'main-result-deliver') attempted.resolve(); }
  };
  await vi.advanceTimersByTimeAsync(500);
  await attempted.promise;
  await f.owner.stop();
  const stored = f.results.pending()[0];
  expect(stored).toMatchObject({ sessionId: work.sessionId, messageId: f.syntheticAttempts[0].message.id });
  f.controls.dropSynthetic = false; f.controls.reply = execute;
  const delivered = Promise.withResolvers();
  f.controls.afterExecution = async (operation) => { if (operation === 'main-result-deliver') delivered.resolve(); };

  await f.build().recover();
  await f.owner.drain();
  await vi.advanceTimersByTimeAsync(500);
  await delivered.promise;
  await f.results.stop();

  expect(f.syntheticAttempts.map(({ message }) => message.id)).toEqual([stored.messageId, stored.messageId]);
  expect(f.synthetic.size).toBe(1);
  expect(f.results.pending()).toEqual([]);
  expect(f.state.prompts).toHaveLength(1);
});

it('reports not-scheduled when the main cannot be read after confirmed dispatch', async () => {
  const f = await fixture({ integratedResults: true });
  const { outcome } = await f.start({ prompt: 'Calculate 2 + 3.' });
  f.controls.afterExecution = async (operation) => { if (operation === 'native-work-create') f.controls.readStatus = 503; };
  await f.owner.recover();
  await f.owner.drain().catch((error) => { expect(error).toBeInstanceOf(AggregateError); });
  f.controls.readStatus = null; f.controls.afterExecution = null;
  await f.owner.recover(); await f.owner.drain();
  expect(await outcome).toMatchObject({ value: { promptDispatched: true, resultDelivery: { status: 'not-scheduled' } } });
  expect(f.results.pending()).toEqual([]);
  expect(f.state.prompts).toHaveLength(1);
});

it('never registers or prompts again after an unacknowledged initial prompt', async () => {
  const f = await fixture({ integratedResults: true }); f.state.acknowledge = false;
  const { outcome } = await f.start({ prompt: 'Calculate 2 + 3.' });
  await f.owner.recover(); await f.owner.drain();
  expect(await outcome).toMatchObject({ value: { promptDispatched: false, resultDelivery: { status: 'not-scheduled' } } });
  await f.owner.recover(); await f.owner.drain();
  expect(f.results.pending()).toEqual([]);
  expect(f.syntheticAttempts).toEqual([]);
  expect(f.state.prompts).toHaveLength(1);
});

it('rejects mismatched subscription context even when payload labels claim agent provenance', async () => {
  const f = await fixture({ integratedResults: true });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const work = await createWork(f);
  // A valid running event cancels registration's initial quiet timer.
  await f.owner.processPayload({ ...event(work.sessionId),
    properties: { sessionID: work.sessionId, status: { type: 'busy' } } }, agent);
  finish(f);
  const payload = { ...event(work.sessionId), origin: 'agent', spaceId: null };
  await f.owner.processPayload(payload, { origin: 'agent', spaceId: 'abcdef123456' });
  await f.owner.processPayload(payload, { origin: 'space', spaceId: 'abcdef123456' });
  await vi.advanceTimersByTimeAsync(500);
  await f.results.stop();

  expect(f.syntheticAttempts).toEqual([]);
  expect(f.results.pending()).toMatchObject([{ sessionId: work.sessionId, parentSessionId: f.main.sessionId }]);
});
