import { expect, it } from 'vitest';
import { fixture } from './split-owner.test-support.js';

it.each(['archived', 'missing'])('checks %s native work after a lost create response and reconstruction', async (change) => {
  const f = await fixture({ nativeCheckout: true });
  f.bot.projects[f.project.id] = 'pr';
  f.state.fault = 'create';
  const { outcome } = await f.start();
  await f.owner.recover();
  await f.owner.drain();
  expect(await outcome).toHaveProperty('error');
  const request = { project: f.project, owner: {
    kind: 'native-session', botId: f.bot.id, sessionId: f.state.atCreate.sessionId,
  } };
  f.state.fault = null;
  await f.owner.stop();
  f.build();
  expect(await f.owner.nativeCheckouts.resolve(request)).toMatchObject({ source: {
    kind: 'native-bot-checkout', sessionId: request.owner.sessionId,
  } });
  if (change === 'archived') f.state.sessions.get(request.owner.sessionId).time.archived = 1;
  else f.state.sessions.delete(request.owner.sessionId);
  const before = f.calls.filter(({ operation }) => operation.startsWith('native-checkout-')).length;

  await expect(f.owner.nativeCheckouts.resolve(request)).rejects.toBeInstanceOf(Error);
  await expect(f.owner.nativeCheckouts.create(request)).rejects.toBeInstanceOf(Error);

  expect(f.calls.filter(({ operation }) => operation.startsWith('native-checkout-'))).toHaveLength(before);
  expect(f.state.prompts).toEqual([]);
  expect(f.state.allocations).toHaveLength(1);
});

it('resolves an earlier bound root while another creation holds selection', async () => {
  const f = await fixture({ nativeCheckout: true });
  f.bot.projects[f.project.id] = 'pr';
  const first = await f.start();
  await f.owner.recover();
  await f.owner.drain();
  const { value } = await first.outcome;
  expect(value.promptDispatched).toBe(true);
  await f.results.stop();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.control.beforeRequest = async (operation) => {
    if (operation !== 'session-select') return;
    entered.resolve();
    await release.promise;
  };
  await f.start();
  await f.owner.recover();
  await entered.promise;
  try {
    expect(await f.owner.nativeCheckouts.resolve({ project: f.project, owner: {
      kind: 'native-session', botId: f.bot.id, sessionId: value.sessionId,
    } })).toMatchObject({ source: { kind: 'native-bot-checkout', sessionId: value.sessionId } });
  } finally {
    const stopping = f.owner.stop();
    release.resolve();
    await stopping;
  }
  expect(f.state.allocations).toHaveLength(1);
  expect(f.state.prompts).toHaveLength(1);
});

it('refuses a creation exemption released while checkout admission is awaiting project authority', async () => {
  const f = await fixture({ nativeCheckout: true });
  f.bot.projects[f.project.id] = 'pr';
  const created = Promise.withResolvers();
  const acknowledge = Promise.withResolvers();
  f.state.afterRequest = async (route) => {
    if (route !== 'POST /api/session') return;
    created.resolve();
    await acknowledge.promise;
  };
  const { outcome } = await f.start();
  await f.owner.recover();
  await created.promise;
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let held = false;
  f.control.beforeWorkProjects = async () => {
    if (held) return;
    held = true; entered.resolve(); await release.promise;
  };
  const request = { project: f.project, owner: {
    kind: 'native-session', botId: f.bot.id, sessionId: f.state.atCreate.sessionId,
  } };
  const resolving = f.owner.nativeCheckouts.resolve(request).then((value) => ({ value }), (error) => ({ error }));
  await entered.promise;
  const settled = Promise.withResolvers();
  f.control.beforeRequest = async (operation) => { if (operation === 'main-create-settle') settled.resolve(); };
  f.state.sessions.get(request.owner.sessionId).time.archived = 1;
  acknowledge.resolve();
  await settled.promise;
  release.resolve();

  expect(await resolving).toMatchObject({ error: { code: 'BOT_WORK_SCOPE_MISMATCH' } });
  await f.owner.drain();
  expect(await outcome).toHaveProperty('error');
  expect(f.state.prompts).toEqual([]);
});
