import { expect, it } from 'vitest';
import { fixture } from './split-owner.test-support.js';
import { botBoundaryError } from '../agent-server/bot-service-contract.js';

it('retains and coalesces wakes admitted while recovery holds an empty inbox snapshot', async () => {
  const f = await fixture();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const reply = f.controls.reply;
  let pages = 0;
  f.controls.reply = async (operation, input) => {
    const result = await reply(operation, input);
    if (operation === 'main-create-pending' && ++pages === 1) {
      entered.resolve();
      await release.promise;
    }
    return result;
  };
  await f.owner.recover();
  await entered.promise;
  const { outcome } = await f.start();

  await Promise.all(Array.from({ length: 5 }, () => f.owner.wake(f.main.sessionId)));
  release.resolve();
  await f.owner.drain();

  expect(pages).toBe(3);
  expect(await outcome).toMatchObject({ value: { promptDispatched: true } });
  expect(f.state.prompts).toHaveLength(1);
  expect(await f.owner.read(f.bot.id)).toEqual(f.main);
  expect(await f.owner.mainFor(f.main.sessionId)).toEqual({ botId: f.bot.id, directory: f.main.directory });
});

it('lets another main finish while the first is held and retains its failure for reconnect', async () => {
  const f = await fixture();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const healthy = Promise.withResolvers();
  const { outcome } = await f.start();
  f.control.beforeRequest = async (operation, input) => {
    if (operation !== 'main-create-pending') return;
    if (input.capture.botId === f.bot.id) {
      entered.resolve();
      await release.promise;
      throw botBoundaryError('BOT_EXECUTION_FAILED', 503);
    }
    healthy.resolve();
  };
  await f.owner.recover();
  await entered.promise;
  f.bots.push({ ...f.bot, id: 'second', name: 'Second' });

  const second = await f.owner.ensure('second');
  await healthy.promise;
  expect(await f.owner.read('second')).toEqual(second);
  release.resolve();
  await expect(f.owner.drain()).rejects.toBeInstanceOf(AggregateError);
  f.control.beforeRequest = async () => {};
  await f.owner.recover();
  await f.owner.drain();

  expect(await outcome).toMatchObject({ value: { promptDispatched: true } });
  expect(f.calls.filter(({ operation, body }) => operation === 'main-create-pending'
    && body.capture.botId === 'second')).toHaveLength(2);
  expect(f.state.prompts).toHaveLength(1);
});

it('replays a lost settlement after reconstruction without creating or prompting again', async () => {
  const f = await fixture();
  const { outcome } = await f.start();
  f.controls.afterExecution = async (operation) => {
    if (operation === 'main-create-settle') throw botBoundaryError('BOT_EXECUTION_FAILED', 503);
  };
  await f.owner.recover();
  await expect(f.owner.drain()).rejects.toBeInstanceOf(AggregateError);
  const { value } = await outcome;
  expect(value).toMatchObject({ promptDispatched: true });
  await f.owner.stop();
  f.controls.afterExecution = null;

  const restored = f.build();
  await restored.recover();
  await restored.drain();

  const settlements = f.requests.filter(({ operation }) => operation === 'main-create-settle').map(({ input }) => input);
  expect(settlements).toHaveLength(2);
  expect(settlements[1]).toEqual(settlements[0]);
  expect(await restored.read(f.bot.id)).toEqual(f.main);
  expect(f.state.prompts.map(({ sessionId }) => sessionId)).toEqual([value.sessionId]);
  expect(f.results.pending()).toMatchObject([{ sessionId: value.sessionId, parentSessionId: f.main.sessionId }]);
});

it('reschedules bounded pages without another wake and stops before starting more work', async () => {
  const f = await fixture();
  const outcomes = [];
  for (let index = 0; index < 17; index++) outcomes.push((await f.start()).outcome);
  const reply = f.controls.reply;
  f.controls.reply = async (operation, input) => {
    const result = await reply(operation, input);
    return operation === 'main-create-pending' ? { requests: result.requests.slice(0, 1) } : result;
  };
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let pages = 0;
  let heldSignal;
  f.control.beforeRequest = async (operation, _input, signal) => {
    if (operation !== 'main-create-pending' || ++pages !== 17) return;
    heldSignal = signal;
    entered.resolve();
    await release.promise;
  };
  await f.owner.recover();
  await entered.promise;
  let drained = false;

  const stopping = f.owner.stop();
  void stopping.then(() => { drained = true; });
  expect(f.owner.stop()).toBe(stopping);
  expect(heldSignal.aborted).toBe(true);
  await new Promise((resolve) => setImmediate(resolve));
  expect(drained).toBe(false);
  await expect(f.owner.wake(f.main.sessionId)).rejects.toBe(heldSignal.reason);
  release.resolve();
  await stopping;

  expect(f.state.prompts).toHaveLength(16);
  expect(pages).toBe(17);
  const restored = f.build();
  await restored.recover();
  await restored.drain();
  const results = await Promise.all(outcomes);
  expect(results.every(({ value }) => value?.promptDispatched)).toBe(true);
  expect(new Set(results.map(({ value }) => value.sessionId)).size).toBe(17);
  expect(f.state.prompts).toHaveLength(17);
});

it('drains an interrupted native creation receipt before shutdown and recovers uncertainty', async () => {
  const f = await fixture();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.state.afterRequest = async (route) => {
    if (route.endsWith('/agent')) {
      entered.resolve();
      await release.promise;
    }
  };
  const { outcome } = await f.start();
  await f.owner.recover();
  await entered.promise;

  const stopping = f.owner.stop();
  release.resolve();
  await stopping;
  f.state.afterRequest = async () => {};
  const restored = f.build();
  await restored.recover();
  await restored.drain();

  expect(await outcome).toMatchObject({ error: { code: 'BOT_MAIN_CREATE_OUTCOME_UNKNOWN', state: 'outcome-unknown' } });
  expect(f.state.allocations).toHaveLength(1);
  expect(f.state.sessions.size).toBe(1);
  expect(f.state.prompts).toEqual([]);
});

it('uses wakes only as hints and never allocates a main for an unknown session', async () => {
  const f = await fixture();

  await f.owner.wake('ses_unrelated');
  await f.owner.drain();

  expect(f.calls).toEqual([]);
  expect(f.created).toHaveLength(1);
  expect(await f.owner.mainFor('ses_unrelated')).toBeNull();
});
