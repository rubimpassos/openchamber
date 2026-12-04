import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { fixture } from './split-owner.test-support.js';
import { botGit } from './production-git.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { createNativeCheckoutOwner } from './production-worktree-owner.js';

const scopeFor = (f, sessionId) => ({
  rootSessionId: sessionId, botId: f.bot.id, projectId: f.project.id, hostDirectory: f.project.path,
});
const requestFor = (f, sessionId) => ({
  project: f.project, owner: { kind: 'native-session', botId: f.bot.id, sessionId },
});
const checkoutCalls = (f) => f.calls.filter(({ operation }) => operation.startsWith('native-checkout-'));
const primary = async (f) => ({
  status: await botGit(f.project.path, ['status', '--porcelain=v1', '-z']),
  index: await fs.readFile(path.join(f.project.path, '.git/index')),
  head: await fs.readFile(path.join(f.project.path, '.git/HEAD')),
  config: await fs.readFile(path.join(f.project.path, '.git/config')),
  contents: await fs.readFile(path.join(f.project.path, 'base.txt'), 'utf8'),
  staged: await fs.readFile(path.join(f.project.path, 'staged.txt'), 'utf8'),
  untracked: await fs.readFile(path.join(f.project.path, 'untracked.txt'), 'utf8'),
});
async function open(f, access = 'pr') {
  f.bot.projects[f.project.id] = access;
  const { outcome } = await f.start();
  await f.owner.recover();
  await f.owner.drain();
  const { value, error } = await outcome;
  expect(error).toBeUndefined();
  await f.results.stop();
  return value;
}

it.each(['pr', 'merge'])('starts %s work from the verified agent checkout after durable owner capture', async (access) => {
  const f = await fixture({ nativeCheckout: true });
  const before = await primary(f);
  let captured;
  f.control.beforeRequest = async (operation, input) => {
    if (operation === 'native-checkout-create') captured = await f.placement.reuse(scopeFor(f, input.owner.sessionId));
  };

  const result = await open(f, access);
  const checkout = await f.owner.nativeCheckouts.resolve(requestFor(f, result.sessionId));

  expect(captured).toMatchObject({ state: 'pending', binding: {
    ...scopeFor(f, result.sessionId), main: (await f.mains.readyCaptures())[0],
    source: { kind: 'native-bot-checkout', sessionId: result.sessionId }, capture: null,
  } });
  expect(captured.binding.sourceDirectory).toBeUndefined();
  expect(checkout.source).toEqual({ kind: 'native-bot-checkout', projectDirectory: f.project.path,
    projectId: f.project.id, botId: f.bot.id, sessionId: result.sessionId });
  expect(f.state.allocations).toEqual([expect.objectContaining({
    source: checkout.source, sourceDirectory: checkout.directory, input: expect.objectContaining({ projectDirectory: f.project.path }),
  })]);
  expect(await fs.readFile(path.join(checkout.directory, 'base.txt'), 'utf8')).toBe('local default\n');
  expect(await botGit(checkout.directory, ['rev-parse', 'HEAD'])).toBe(await botGit(f.project.path, ['rev-parse', 'main']));
  expect(f.state.prompts).toMatchObject([{ sessionId: result.sessionId, record: {
    permissions: expect.arrayContaining([{ action: 'edit', resource: '*', effect: 'allow' },
      { action: 'apply_patch', resource: '*', effect: 'allow' }]),
  } }]);
  expect(await primary(f)).toEqual(before);

  await f.owner.stop();
  f.build();
  const [resolved, repeated] = await Promise.all([
    f.owner.nativeCheckouts.resolve(requestFor(f, result.sessionId)),
    f.owner.nativeCheckouts.create(requestFor(f, result.sessionId)),
  ]);
  expect(resolved).toEqual(checkout);
  expect(repeated).toEqual(checkout);
  await f.owner.recover();
  await f.owner.drain();
  expect(f.state.allocations).toHaveLength(1);
  expect(f.state.prompts).toHaveLength(1);
  expect(await primary(f)).toEqual(before);
});

it('keeps read work on project copy without an agent checkout capability', async () => {
  const f = await fixture({ nativeCheckout: true });
  const result = await open(f, 'read');
  expect(f.state.allocations).toMatchObject([{ source: { kind: 'project', directory: f.project.path },
    sourceDirectory: f.project.path }]);
  expect(checkoutCalls(f)).toEqual([]);
  const permissions = f.state.sessions.get(result.sessionId).permissions;
  expect(permissions).not.toContainEqual({ action: 'edit', resource: '*', effect: 'allow' });
  await expect(f.owner.nativeCheckouts.create(requestFor(f, result.sessionId))).rejects.toBeInstanceOf(Error);
  expect(checkoutCalls(f)).toEqual([]);
});

it('allocates no checkout when the durable preallocation write fails', async () => {
  const f = await fixture({ nativeCheckout: true });
  f.bot.projects[f.project.id] = 'pr';
  const { outcome } = await f.start();
  const rename = fs.rename;
  const write = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to.includes('/work-space-placement/')) throw new Error('Controlled preallocation persistence failure');
    return rename(from, to);
  });
  try { await f.owner.recover(); await f.owner.drain(); }
  finally { write.mockRestore(); }
  expect(await outcome).toHaveProperty('error');
  expect(checkoutCalls(f)).toEqual([]);
  expect(f.state.allocations).toEqual([]);
});

it.each(['read', 'disabled', 'unregistered', 'moved', 'host', 'archived', 'missing', 'binding', 'main'])(
  'refuses a bound checkout after %s authority changes without another checkout RPC', async (change) => {
    const f = await fixture({ nativeCheckout: true });
    const result = await open(f);
    const request = structuredClone(requestFor(f, result.sessionId));
    const before = checkoutCalls(f).length;
    if (change === 'read') f.bot.projects[f.project.id] = 'read';
    if (change === 'disabled') f.bot.enabled = false;
    if (change === 'unregistered') f.projects.splice(0);
    if (change === 'moved') f.projects.splice(0, 1, { ...f.project, path: path.join(f.root, 'other') });
    if (change === 'host') f.bot.isolated = false;
    if (change === 'archived') f.state.sessions.get(result.sessionId).time.archived = 1;
    if (change === 'missing') f.state.sessions.delete(result.sessionId);
    if (change === 'binding') await fs.rm(path.join(f.dataDir, 'bots/work-sessions',
      `${digestMutationInput({ sessionId: result.sessionId })}.json`));
    if (change === 'main') {
      f.sessions.get(f.main.sessionId).time = { archived: 1 };
      await f.owner.ensure(f.bot.id);
      await f.owner.drain();
    }

    await expect(f.owner.nativeCheckouts.resolve(request)).rejects.toBeInstanceOf(Error);
    await expect(f.owner.nativeCheckouts.create(request)).rejects.toBeInstanceOf(Error);
    expect(checkoutCalls(f)).toHaveLength(before);
    expect(f.state.prompts).toHaveLength(1);
  },
);

it('refuses a caller-selected root and a ready root whose private work binding changed', async () => {
  const f = await fixture({ nativeCheckout: true });
  const result = await open(f);
  const before = checkoutCalls(f).length;
  await expect(f.owner.nativeCheckouts.create(requestFor(f, 'ses_unallocated'))).rejects.toBeInstanceOf(Error);
  const file = path.join(f.dataDir, 'bots/work-sessions', `${digestMutationInput({ sessionId: result.sessionId })}.json`);
  const binding = JSON.parse(await fs.readFile(file, 'utf8'));
  await fs.writeFile(file, JSON.stringify({ ...binding, role: 'auxiliary' }));
  await expect(f.owner.nativeCheckouts.resolve(requestFor(f, result.sessionId))).rejects.toBeInstanceOf(Error);
  expect(checkoutCalls(f)).toHaveLength(before);
});

it('refuses stale edit permissions when correction access becomes read during selection', async () => {
  const f = await fixture({ nativeCheckout: true });
  f.bot.projects[f.project.id] = 'pr';
  f.controls.afterExecution = async (operation) => {
    if (operation === 'session-select') f.bot.projects[f.project.id] = 'read';
  };
  const { outcome } = await f.start();
  await f.owner.recover();
  await f.owner.drain();
  expect(await outcome).toHaveProperty('error');
  expect(checkoutCalls(f)).toEqual([]);
  expect(f.state.sessions.size).toBe(0);
  expect(f.state.prompts).toEqual([]);
});

it('retains a checkout after access is revoked during allocation and never replays creation', async () => {
  const f = await fixture({ nativeCheckout: true });
  f.bot.projects[f.project.id] = 'pr';
  let allocated;
  f.controls.afterExecution = async (operation, input) => {
    if (operation !== 'native-checkout-create') return;
    allocated = input.owner.sessionId;
    f.bot.projects[f.project.id] = 'read';
  };
  const { outcome } = await f.start();
  await f.owner.recover();
  await f.owner.drain();
  expect(await outcome).toHaveProperty('error');
  expect(f.state.allocations).toEqual([]);
  expect(f.state.sessions.size).toBe(0);
  expect(f.state.prompts).toEqual([]);
  const checkout = await createNativeCheckoutOwner(f.deps.dataDir).resolve(requestFor(f, allocated));
  expect(checkout.owner.sessionId).toBe(allocated);
  expect(await f.placement.reuse(scopeFor(f, allocated))).toMatchObject({ state: 'unavailable', binding: {
    rootSessionId: allocated, sourceDirectory: checkout.directory,
  } });
  f.bot.projects[f.project.id] = 'pr';
  await f.owner.stop();
  f.build();
  await f.owner.recover();
  await f.owner.drain();
  expect(checkoutCalls(f).filter(({ operation }) => operation === 'native-checkout-create')).toHaveLength(1);
  expect(f.state.prompts).toEqual([]);
});

it('rechecks correction access after a held native-session read before resolving the checkout', async () => {
  const f = await fixture({ nativeCheckout: true });
  const result = await open(f);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const before = checkoutCalls(f).length;
  f.state.afterRequest = async (route) => {
    if (route !== `GET /api/session/${result.sessionId}`) return;
    entered.resolve();
    await release.promise;
  };
  const resolving = f.owner.nativeCheckouts.resolve(requestFor(f, result.sessionId));
  const outcome = resolving.then((value) => ({ value }), (error) => ({ error }));
  await entered.promise;
  f.bot.projects[f.project.id] = 'read';
  release.resolve();
  expect(await outcome).toMatchObject({ error: { code: 'BOT_PROJECT_ACCESS_REQUIRED' } });
  expect(checkoutCalls(f)).toHaveLength(before);
});

it('retains an uncertain agent checkout response without creating or replaying native work', async () => {
  const f = await fixture({ nativeCheckout: true });
  f.bot.projects[f.project.id] = 'pr';
  let allocated;
  f.controls.afterExecution = async (operation, input) => {
    if (operation !== 'native-checkout-create') return;
    allocated = input.owner.sessionId;
    throw new Error('Controlled lost checkout response');
  };
  const { outcome } = await f.start();
  await f.owner.recover();
  await f.owner.drain();
  expect(await outcome).toHaveProperty('error');
  const checkout = await createNativeCheckoutOwner(f.deps.dataDir).resolve(requestFor(f, allocated));
  expect(checkout.owner.sessionId).toBe(allocated);
  expect(await f.placement.reuse(scopeFor(f, allocated))).toMatchObject({
    state: 'unavailable', binding: { rootSessionId: allocated, capture: null },
  });
  await f.owner.stop();
  f.build();
  await f.owner.recover();
  await f.owner.drain();
  expect(checkoutCalls(f)).toHaveLength(1);
  expect(f.state.allocations).toEqual([]);
  expect(f.state.sessions.size).toBe(0);
});
