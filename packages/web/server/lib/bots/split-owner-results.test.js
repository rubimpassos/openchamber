import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { fixture } from './split-owner.test-support.js';

afterEach(() => vi.useRealTimers());

const message = (sessionId) => ({
  id: 'msg_0123456789abcdef', text: 'Read completed.', description: 'Read result',
  metadata: { source: 'openchamber-session', sessionID: sessionId, state: 'completed' },
  delivery: 'steer', resume: true,
});

it.each([false, true])('delivers placed work through the receiver-only main with archived=%s', async (archived) => {
  const f = await fixture();
  const { outcome } = await f.start();
  await f.owner.recover();
  await f.owner.drain();
  const { value } = await outcome;
  const delivered = Promise.withResolvers();
  f.controls.afterExecution = async (operation) => {
    if (operation === 'main-result-deliver') delivered.resolve();
  };
  f.state.active = {};
  f.state.messages = [
    { id: 'idle_done', type: 'idle', outcome: 'succeeded', time: { created: 2 } },
    { id: 'msg_answer', type: 'assistant', content: [{ type: 'text', text: 'Read completed.' }], time: { created: 1 } },
  ];
  if (archived) f.sessions.get(f.main.sessionId).time = { archived: 101 };

  await f.results.processPayload({
    type: 'session.status', properties: { sessionID: value.sessionId, status: { type: 'idle' } },
  }, f.space.id);
  await delivered.promise;
  await f.results.stop();

  expect([...f.synthetic.values()]).toMatchObject([{
    text: expect.stringContaining('Read completed.'),
    metadata: { sessionID: value.sessionId, state: 'completed' }, resume: !archived,
  }]);
  expect(f.syntheticAttempts).toEqual([{
    sessionId: f.main.sessionId, message: [...f.synthetic.values()][0],
  }]);
  expect(f.results.pending()).toEqual([]);
  expect(f.state.prompts).toHaveLength(1);
});

it('retains the collector entry and exact persisted ID after a lost main delivery, then retries once', async () => {
  const failed = Promise.withResolvers();
  const f = await fixture({ retryDelayMs: () => { failed.resolve(); return 100; } });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { outcome } = await f.start();
  await f.owner.recover();
  await f.owner.drain();
  const { value } = await outcome;
  const delivered = Promise.withResolvers();
  f.controls.afterExecution = async (operation) => {
    if (operation === 'main-result-deliver') delivered.resolve();
  };
  f.controls.dropSynthetic = true;
  f.state.active = {};
  f.state.messages = [
    { id: 'idle_done', type: 'idle', outcome: 'succeeded', time: { created: 2 } },
    { id: 'msg_answer', type: 'assistant', content: [{ type: 'text', text: 'Read completed.' }], time: { created: 1 } },
  ];
  await f.results.processPayload({
    type: 'session.status', properties: { sessionID: value.sessionId, status: { type: 'idle' } },
  }, f.space.id);
  await vi.advanceTimersByTimeAsync(1);
  await failed.promise;
  const pending = structuredClone(f.results.pending());
  const stored = JSON.parse(await fs.readFile(path.join(f.dataDir, 'dispatch-results.json'), 'utf8'));
  expect(stored.entries).toEqual(pending);
  expect(pending).toEqual([expect.objectContaining({
    sessionId: value.sessionId, parentSessionId: f.main.sessionId,
    messageId: f.syntheticAttempts[0].message.id,
  })]);
  expect(f.syntheticAttempts).toHaveLength(1);
  f.controls.dropSynthetic = false;

  await vi.advanceTimersByTimeAsync(100);
  await delivered.promise;
  await f.results.stop();

  expect(f.syntheticAttempts.map(({ sessionId, message }) => [sessionId, message.id])).toEqual([
    [f.main.sessionId, pending[0].messageId], [f.main.sessionId, pending[0].messageId],
  ]);
  expect([...f.synthetic.values()]).toEqual([f.syntheticAttempts[0].message]);
  expect(f.results.pending()).toEqual([]);
});

it('exposes the existing receiver for captured work and preserves a lost delivery ID', async () => {
  const f = await fixture();
  const { outcome } = await f.start();
  await f.owner.recover();
  await f.owner.drain();
  const { value } = await outcome;
  const receiver = await f.owner.receiverFor(f.main.sessionId);
  const result = message(value.sessionId);
  expect(await receiver.isSessionArchived(f.main.sessionId)).toBe(false);
  f.controls.dropSynthetic = true;
  await expect(receiver.sendSynthetic(f.main.sessionId, result)).rejects.toMatchObject({ status: 503 });
  f.controls.dropSynthetic = false;

  await receiver.sendSynthetic(f.main.sessionId, result);
  await f.owner.drain();

  expect(f.syntheticAttempts.map(({ message }) => message.id)).toEqual([result.id, result.id]);
  expect([...f.synthetic.values()]).toEqual([result]);
  expect(f.results.pending()).toMatchObject([{ sessionId: value.sessionId, parentSessionId: f.main.sessionId }]);
});

it.each(['another session', 'revoked access', 'replaced main'])('refuses result delivery after %s loses the private association', async (kind) => {
  const f = await fixture();
  const { outcome } = await f.start();
  await f.owner.recover();
  await f.owner.drain();
  const { value } = await outcome;
  const receiver = await f.owner.receiverFor(f.main.sessionId);
  if (kind === 'revoked access') delete f.bot.projects[f.project.id];
  if (kind === 'replaced main') {
    f.sessions.get(f.main.sessionId).time = { archived: 101 };
    await f.owner.ensure(f.bot.id);
    await f.owner.drain();
  }

  await expect(receiver.sendSynthetic(f.main.sessionId,
    message(kind === 'another session' ? 'ses_unrelated' : value.sessionId))).rejects.toMatchObject({ status: 503 });

  expect([...f.synthetic.values()]).toEqual([]);
});

it('joins an admitted receiver read on stop and propagates the same cancellation reason', async () => {
  const f = await fixture();
  const receiver = await f.owner.receiverFor(f.main.sessionId);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let heldSignal;
  f.control.beforeRequest = async (operation, _input, signal) => {
    if (operation !== 'main-read') return;
    heldSignal = signal;
    entered.resolve();
    await release.promise;
  };
  const reading = receiver.isSessionArchived(f.main.sessionId);
  const failed = reading.then(() => null, (error) => error);
  await entered.promise;
  let closed = false;

  const stopping = f.owner.stop().then(() => { closed = true; });
  expect(heldSignal.aborted).toBe(true);
  await new Promise((resolve) => setImmediate(resolve));
  expect(closed).toBe(false);
  release.resolve();
  await stopping;

  expect(await failed).toBe(heldSignal.reason);
  await expect(receiver.isSessionArchived(f.main.sessionId)).rejects.toBe(heldSignal.reason);
});
