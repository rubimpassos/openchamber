import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { fixture } from './host-split.test-support.js';
import { cleanups } from '../agent-server/bot-service-main.test-support.js';

afterEach(() => vi.useRealTimers());

const finish = (f) => {
  f.state.active = {};
  f.state.messages = [
    { id: 'idle_done', type: 'idle', outcome: 'succeeded', time: { created: 2 } },
    { id: 'msg_answer', type: 'assistant', content: [{ type: 'text', text: 'Captured result.' }], time: { created: 1 } },
  ];
};

it.each([false, true])('delivers one captured root result to its mapped agent main with archived=%s', async (archived) => {
  const f = await fixture();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { outcome } = await f.start();
  await f.host.start();
  await f.host.splitMain.drain();
  const { value } = await outcome;
  finish(f);
  // This child-provided claim cannot change the private root's delivery lifetime.
  f.state.sessions.get(value.sessionId).metadata = {
    openchamber: { kind: 'operator-child', parentID: f.main.sessionId },
  };
  if (archived) f.sessions.get(f.main.sessionId).time = { archived: 10 };
  const delivered = Promise.withResolvers();
  f.controls.afterExecution = async (operation) => { if (operation === 'main-result-deliver') delivered.resolve(); };

  await vi.advanceTimersByTimeAsync(500);
  await delivered.promise;
  await f.results.stop();

  expect(f.syntheticAttempts).toEqual([{
    sessionId: f.main.sessionId, message: expect.objectContaining({
      text: expect.stringContaining('Captured result.'), resume: !archived,
      metadata: expect.objectContaining({ sessionID: value.sessionId, state: 'completed' }),
    }),
  }]);
  expect(f.results.pending()).toEqual([]);
});

it('restores only the dedicated collector records and recovers missed completion once', async () => {
  const f = await fixture();
  const ordinary = JSON.stringify({ version: 1, entries: [{
    id: 'ordinary', parentSessionId: 'ses_ordinary_parent', sessionId: 'ses_ordinary_source',
    dispatchedAt: 1, afterIdleId: null,
  }] });
  await fs.writeFile(path.join(f.dataDir, 'dispatch-results.json'), ordinary);
  const { outcome } = await f.start();
  await f.host.start();
  await f.host.splitMain.drain();
  const { value } = await outcome;
  await f.host.stop();
  const stored = JSON.parse(await fs.readFile(path.join(f.dataDir, 'bots/split-results/dispatch-results.json'), 'utf8'));
  expect(stored.entries).toMatchObject([{ sessionId: value.sessionId, parentSessionId: f.main.sessionId }]);
  finish(f);
  const delivered = Promise.withResolvers();
  f.controls.afterExecution = async (operation) => { if (operation === 'main-result-deliver') delivered.resolve(); };
  const restored = f.h.buildHost();
  cleanups.push(() => restored.stop());

  const starting = restored.start();
  expect(restored.start()).toBe(starting);
  await starting;
  await restored.reconnectMain({ origin: 'agent', spaceId: null });
  await delivered.promise;
  await f.results.stop();
  await restored.stop();

  expect(f.syntheticAttempts).toHaveLength(1);
  expect(f.results.pending()).toEqual([]);
  expect(await fs.readFile(path.join(f.dataDir, 'dispatch-results.json'), 'utf8')).toBe(ordinary);
});

it.each(['ses_unrecorded', 'main'])('refuses registration when the source has no captured Space: %s', async (source) => {
  const f = await fixture();
  await f.host.start();
  await f.host.splitMain.drain();

  await expect(f.results.register({
    parentSessionId: f.main.sessionId, sessionId: source === 'main' ? f.main.sessionId : source, dispatchedAt: 1,
  })).rejects.toMatchObject({ code: 'BOT_WORK_SOURCE_UNAVAILABLE' });

  expect(f.results.pending()).toEqual([]);
  expect(f.syntheticAttempts).toEqual([]);
});

it('refuses registration to another valid mapped main before writing a result entry', async () => {
  const f = await fixture();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { outcome } = await f.start();
  await f.host.start();
  await f.host.splitMain.drain();
  const { value } = await outcome;
  expect((await f.h.saveBots([f.bot, { ...f.bot, id: 'other-bot', name: 'Other Bot' }])).status).toBe(200);
  const other = await f.host.splitMain.ensure('other-bot');
  await f.host.splitMain.drain();

  await expect(f.results.register({
    parentSessionId: other.sessionId, sessionId: value.sessionId, dispatchedAt: 1, afterIdleId: null,
  })).rejects.toMatchObject({ code: 'BOT_MAIN_SOURCE_WORK_REQUIRED' });

  expect(f.results.pending()).toMatchObject([{ parentSessionId: f.main.sessionId, sessionId: value.sessionId }]);
  expect(f.results.pending()).toHaveLength(1);
  expect(f.syntheticAttempts).toEqual([]);
});

it('retains a result when the mapped main has no native receiver instead of using a source backend', async () => {
  const f = await fixture();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { outcome } = await f.start();
  await f.host.start();
  await f.host.splitMain.drain();
  const { value } = await outcome;
  finish(f);
  f.sessions.delete(f.main.sessionId);
  const refusedRead = Promise.withResolvers();
  f.controls.beforeRead = async (req) => {
    if (req.params.id === f.main.sessionId) refusedRead.resolve();
  };

  await vi.advanceTimersByTimeAsync(500);
  await refusedRead.promise;
  await f.results.stop();

  expect(f.results.pending()).toMatchObject([{ sessionId: value.sessionId, parentSessionId: f.main.sessionId }]);
  expect(f.syntheticAttempts).toEqual([]);
  expect(f.h.records.size).toBe(0);
});
