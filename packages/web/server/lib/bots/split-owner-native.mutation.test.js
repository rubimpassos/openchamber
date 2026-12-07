import fs from 'node:fs/promises';
import { expect, it } from 'vitest';
import { fixture } from './split-owner.test-support.js';
import { cleanups } from '../agent-server/bot-service-main.test-support.js';
import { checkoutMutation } from '../agent-server/bot-service-native-checkout.test-support.js';
import { assertSplitNativeCheckout } from './split-work-create.js';

it('loses successful native creation when durable preallocation is removed in a disposable module', async () => {
  const directory = await fs.mkdtemp('/tmp/opencode/split-placement-mutation-');
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true }));
  const mutated = await checkoutMutation(directory, {
    module: '../bots/work-space-placement.ts',
    from: 'let binding = await records.write(key, pending);',
    to: 'let binding = bindingSchema.parse(pending);',
  });
  const f = await fixture({ nativeCheckout: true, placementFactory: mutated.createBotWorkSpacePlacement });
  f.bot.projects[f.project.id] = 'pr';
  const { outcome } = await f.start();
  await f.owner.recover();
  await f.owner.drain();
  expect(await outcome).toMatchObject({ error: { code: 'BOT_WORK_SPACE_SCOPE_MISMATCH' } });
  await expect(expect(outcome).resolves.toMatchObject({ value: { promptDispatched: true } })).rejects.toThrow();
  expect(f.calls.filter(({ operation }) => operation === 'native-checkout-create')).toEqual([]);
  expect(f.state.allocations).toEqual([]);
});

it('loses current-grant refusal when checkout admission is removed in a disposable module', async () => {
  const directory = await fs.mkdtemp('/tmp/opencode/split-admission-mutation-');
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true }));
  const mutated = await checkoutMutation(directory, {
    module: '../bots/split-owner.ts',
    from: 'await options.work.assertSplitNativeCheckout(request, main);',
    to: 'void request;',
  });
  const f = await fixture({ nativeCheckout: true, ownerFactory: mutated.createSplitBotOwner });
  f.bot.projects[f.project.id] = 'pr';
  const { outcome } = await f.start();
  await f.owner.recover();
  await f.owner.drain();
  const { value } = await outcome;
  expect(value.promptDispatched).toBe(true);
  f.bot.projects[f.project.id] = 'read';
  const request = { project: f.project, owner: { kind: 'native-session', botId: f.bot.id, sessionId: value.sessionId } };
  await expect(expect(f.owner.nativeCheckouts.resolve(request)).rejects.toBeInstanceOf(Error)).rejects.toThrow('promise resolved');
});

it('provisions under revoked access when the final placement admission is removed in a disposable module', async () => {
  const directory = await fs.mkdtemp('/tmp/opencode/split-provision-mutation-');
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true }));
  const mutated = await checkoutMutation(directory, {
    module: '../bots/work-space-placement.ts',
    from: 'await request.assertCurrent?.();',
    to: 'void request;',
  });
  const f = await fixture({ nativeCheckout: true, placementFactory: mutated.createBotWorkSpacePlacement });
  f.bot.projects[f.project.id] = 'pr';
  f.controls.afterExecution = async (operation) => {
    if (operation === 'native-checkout-create') f.bot.projects[f.project.id] = 'read';
  };
  const { outcome } = await f.start();
  await f.owner.recover();
  await f.owner.drain();
  expect(await outcome).toHaveProperty('error');
  expect(f.state.sessions.size).toBe(0);
  expect(f.state.allocations).toHaveLength(1);
  expect(() => expect(f.state.allocations).toEqual([])).toThrow();
});

it('retains the stale creation exemption when its release check is removed in a disposable module', async () => {
  const directory = await fs.mkdtemp('/tmp/opencode/split-release-mutation-');
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true }));
  const mutated = await checkoutMutation(directory, {
    module: '../bots/split-work-create.ts',
    from: 'if (creating && !owners.isCreating()) refuseScope();',
    to: 'void creating;',
  });
  const f = await fixture({ nativeCheckout: true });
  f.bot.projects[f.project.id] = 'pr';
  const { outcome } = await f.start();
  await f.owner.recover();
  await f.owner.drain();
  const { value } = await outcome;
  expect(value.promptDispatched).toBe(true);
  await f.results.stop();
  const main = (await f.mains.readyCaptures())[0];
  const request = { project: f.project, owner: { kind: 'native-session', botId: f.bot.id, sessionId: value.sessionId } };
  let creating = true;
  const owners = { read: f.work.read, isCreating: () => creating, options: { ...f.workOptions,
    mainFor: (id) => f.owner.mainFor(id),
    listProjects: async () => { creating = false; return f.projects; },
  } };
  await expect(assertSplitNativeCheckout(owners, request, main)).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });
  creating = true;
  await expect(expect(mutated.assertSplitNativeCheckout(owners, request, main)).rejects.toBeInstanceOf(Error))
    .rejects.toThrow('promise resolved');
});
