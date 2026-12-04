import { expect } from 'vitest';
import { fixture } from './host-split.test-support.js';
import { cleanups } from '../agent-server/bot-service-main.test-support.js';
import fs from 'node:fs/promises';
import path from 'node:path';

export const localFallback = () => { throw new Error('The front-door local control service is unavailable'); };
export const open = async () => {
  const f = await fixture({ withWorkInbox: true });
  const { outcome } = await f.start({ prompt: 'Explain calculator addition.', title: 'Calculator' });
  await f.host.start();
  await f.host.splitMain.drain();
  const { value: root, error } = await outcome;
  expect(error).toBeUndefined();
  return { ...f, root, get results() { return f.results; } };
};
export const request = (f, callId = 'call_auxiliary') => ({
  sessionId: f.root.sessionId, callId,
  parameters: { ownWork: true, prompt: 'Explain why adding 2 and 3 gives 5.', title: 'Addition explanation',
    model: 'catalog/upstream', agent: 'build', variant: 'high' },
});
export const waitPending = async (f, input) => {
  const announced = Promise.withResolvers();
  f.state.onWorkPending = (id) => { if (id === input.sessionId) announced.resolve(); };
  const controller = new AbortController();
  const outcome = f.child.delegate(input, controller.signal).then((value) => ({ value }), (error) => ({ error }));
  cleanups.push(async () => { controller.abort(); await outcome; });
  await announced.promise;
  return { outcome };
};
export const complete = (f, sessionId, index = 1) => {
  delete f.state.active[sessionId];
  f.state.messagePages.set(sessionId, [
    { id: `idle_${index}`, type: 'idle', outcome: 'succeeded', time: { created: index * 2 } },
    { id: `msg_answer${index}`, type: 'assistant', content: [{ type: 'text', text: `Calculator result ${index}.` }], time: { created: index * 2 - 1 } },
    ...(f.state.messagePages.get(sessionId) ?? []),
  ]);
};
export const resultAttempts = (f) => f.state.requests.filter(({ path, body }) =>
  path.endsWith('/synthetic') && body.metadata?.source === 'openchamber-session');
export const waitResult = (f) => {
  const delivered = Promise.withResolvers();
  f.state.afterRequest = async (route, body) => {
    if (route.endsWith('/synthetic') && body.metadata?.source === 'openchamber-session') delivered.resolve();
  };
  return delivered.promise;
};
export const createAuxiliary = async () => {
  const f = await open();
  const { outcome } = await waitPending(f, request(f));
  await f.host.pullWorkDelegation(f.space.id, f.root.sessionId, localFallback);
  const { value: auxiliary, error } = await outcome;
  expect(error).toBeUndefined();
  expect(auxiliary.resultDelivery.status).toBe('pending');
  return { ...f, auxiliary, get results() { return f.results; } };
};
/** Observe the real collector's durable cursor, before triggering the turn. */
export const waitEntry = (f, sessionId, matches) => {
  const controller = new AbortController();
  const directory = path.join(f.dataDir, 'bots/split-results');
  const changes = fs.watch(directory, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]) });
  cleanups.push(() => controller.abort());
  return (async () => {
    for await (const change of changes) {
      if (change.filename !== 'dispatch-results.json') continue;
      const saved = JSON.parse(await fs.readFile(path.join(directory, change.filename), 'utf8'));
      const entry = saved.entries.find((entry) => entry.sessionId === sessionId);
      if (matches(entry)) return entry;
    }
  })().finally(() => controller.abort());
};
