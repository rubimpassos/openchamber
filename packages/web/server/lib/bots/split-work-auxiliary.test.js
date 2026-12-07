import { expect, it } from 'vitest';
import { cleanups } from '../agent-server/bot-service-main.test-support.js';
import { BOT_WORK_SPACE_INBOX_ROUTE } from './work-space-inbox.js';
import { localFallback, open, request, waitPending, complete, waitResult, resultAttempts } from './split-work-auxiliary.test-support.js';

it('creates one native ownWork auxiliary and delivers its result only to its captured work root', async () => {
  const f = await open();
  const input = request(f);
  const { outcome } = await waitPending(f, input);

  await f.host.pullWorkDelegation(f.space.id, f.root.sessionId, localFallback);
  const { value: auxiliary, error } = await outcome;

  expect(error).toBeUndefined();
  expect(auxiliary).toMatchObject({ projectId: f.project.id, directory: f.space.directory,
    promptDispatched: true, model: { providerID: 'catalog', modelID: 'chosen' },
    resultDelivery: { status: 'pending' } });
  expect(await f.work.read(auxiliary.sessionId)).toMatchObject({
    role: 'auxiliary', parentSessionId: f.root.sessionId, mainSessionId: f.main.sessionId,
    botId: f.bot.id, projectId: f.project.id,
    space: { rootSessionId: f.root.sessionId, spaceId: f.space.id, hostDirectory: f.project.path },
  });
  expect(f.state.sessions.get(auxiliary.sessionId).metadata.openchamber)
    .toMatchObject({ kind: 'operator-child', parentID: f.root.sessionId });
  const prompt = f.state.prompts.find(({ sessionId }) => sessionId === auxiliary.sessionId);
  expect(prompt).toMatchObject({ text: input.parameters.prompt, id: `msg_${auxiliary.sessionId.slice(4)}`,
    record: { permissions: expect.arrayContaining([
      { action: 'question', resource: '*', effect: 'deny' },
      { action: 'openchamber_secret', resource: '*', effect: 'deny' },
    ]) } });
  expect(f.state.allocations).toHaveLength(1);
  expect(f.state.requests.every(({ spaceId }) => spaceId === f.space.id)).toBe(true);
  expect(f.results.pending()).toEqual(expect.arrayContaining([
    expect.objectContaining({ sessionId: f.root.sessionId, parentSessionId: f.main.sessionId }),
    expect.objectContaining({ sessionId: auxiliary.sessionId, parentSessionId: f.root.sessionId }),
  ]));
  expect(await f.child.delegate(input)).toEqual(auxiliary);
  expect(f.state.prompts).toHaveLength(2);
  const { outcome: other } = await f.start({ prompt: 'Explain multiplication.', title: 'Another calculator' });
  await f.host.splitMain.recover();
  await f.host.splitMain.drain();
  expect(await other).toHaveProperty('value.promptDispatched', true);
  f.state.sessions.get(f.root.sessionId).permissions = [{ action: 'edit', resource: '*', effect: 'allow' }];
  const delivered = waitResult(f);
  complete(f, auxiliary.sessionId);
  await f.results.processPayload({ type: 'session.status', properties: {
    sessionID: auxiliary.sessionId, status: { type: 'idle' },
  } }, f.space.id);
  await delivered;
  await f.results.stop();
  expect([...f.state.synthetics.values()]).toEqual([expect.objectContaining({
    sessionId: f.root.sessionId, text: expect.stringContaining('Calculator result 1.'),
    metadata: expect.objectContaining({ sessionID: auxiliary.sessionId }), resume: true,
  })]);
  expect(resultAttempts(f)).toHaveLength(1);
  expect(f.syntheticAttempts).toEqual([]);
  expect(f.state.sessions.get(f.root.sessionId).permissions).toContainEqual({ action: '*', resource: '*', effect: 'deny' });
  expect(f.state.sessions.get(f.root.sessionId).permissions).not.toContainEqual({ action: 'edit', resource: '*', effect: 'allow' });
});

it('inherits the captured parent Space selection when the auxiliary omits its model', async () => {
  const f = await open();
  f.deps.readSettings = async () => ({ projects: [f.project], defaultModel: 'other/chosen', defaultAgent: 'build' });
  const input = request(f);
  delete input.parameters.model;
  delete input.parameters.agent;
  delete input.parameters.variant;
  const { outcome } = await waitPending(f, input);

  await f.host.pullWorkDelegation(f.space.id, f.root.sessionId, localFallback);
  const { value: auxiliary, error } = await outcome;

  expect(error).toBeUndefined();
  expect(auxiliary).toMatchObject({ projectId: f.project.id, directory: f.space.directory,
    promptDispatched: true, model: { providerID: 'catalog', modelID: 'chosen' },
    agent: 'build', variant: 'high', resultDelivery: { status: 'pending' } });
  expect(f.state.sessions.get(auxiliary.sessionId).model)
    .toEqual({ id: 'chosen', providerID: 'catalog', variant: 'high' });
  expect(await f.work.read(auxiliary.sessionId)).toMatchObject({
    role: 'auxiliary', parentSessionId: f.root.sessionId, space: { spaceId: f.space.id },
  });
  expect(f.state.allocations).toHaveLength(1);
  expect(f.state.requests.every(({ spaceId }) => spaceId === f.space.id)).toBe(true);
});

it('inherits the parent model and agent while treating the default variant sentinel as no named effort', async () => {
  const f = await open();
  f.deps.readSettings = async () => ({ projects: [f.project], defaultModel: 'other/chosen', defaultAgent: 'planner' });
  // OpenCode stores the `default` variant sentinel on a real parent without a named effort.
  f.state.sessions.get(f.root.sessionId).model.variant = 'default';
  const input = request(f);
  delete input.parameters.model;
  delete input.parameters.agent;
  delete input.parameters.variant;
  const { outcome } = await waitPending(f, input);

  await f.host.pullWorkDelegation(f.space.id, f.root.sessionId, localFallback);
  const { value: auxiliary, error } = await outcome;

  expect(error).toBeUndefined();
  expect(auxiliary).toMatchObject({ projectId: f.project.id, directory: f.space.directory,
    promptDispatched: true, model: { providerID: 'catalog', modelID: 'chosen' },
    agent: 'build', resultDelivery: { status: 'pending' } });
  expect(auxiliary.variant).toBeUndefined();
  expect(f.state.sessions.get(auxiliary.sessionId).model)
    .toEqual({ id: 'chosen', providerID: 'catalog' });
  expect(await f.work.read(auxiliary.sessionId)).toMatchObject({
    role: 'auxiliary', parentSessionId: f.root.sessionId, space: { spaceId: f.space.id },
  });
  expect(f.state.allocations).toHaveLength(1);
  expect(f.state.requests.every(({ spaceId }) => spaceId === f.space.id)).toBe(true);
});

it('replays a retained auxiliary settlement after host restart without another native creation', async () => {
  const f = await open();
  const input = request(f);
  const { outcome } = await waitPending(f, input);
  f.state.fault = 'settlement';
  await expect(f.host.pullWorkDelegation(f.space.id, f.root.sessionId, localFallback))
    .rejects.toThrow('Controlled lost inbox settlement');
  await f.host.stop();
  const prompts = structuredClone(f.state.prompts);
  f.state.fault = null;
  const restored = f.h.buildHost();
  cleanups.push(() => restored.stop());
  await restored.start();
  await restored.splitMain.drain();

  await restored.recoverWorkDelegations(f.space.id, localFallback);

  expect(await outcome).toMatchObject({ value: { sessionId: prompts[1].sessionId, promptDispatched: true } });
  expect(f.state.prompts).toEqual(prompts);
  expect(f.state.sessions.size).toBe(2);
  expect(f.state.allocations).toHaveLength(1);
});

it.each(['create', 'prompt'])('retains an uncertain auxiliary %s without retrying native work after reconstruction', async (fault) => {
  const f = await open();
  const input = request(f);
  const { outcome } = await waitPending(f, input);
  f.state.fault = fault;
  await f.host.pullWorkDelegation(f.space.id, f.root.sessionId, localFallback);
  expect(await outcome).toHaveProperty('error');
  await f.host.stop();
  const count = f.state.prompts.length;
  f.state.fault = null;
  const restored = f.h.buildHost();
  cleanups.push(() => restored.stop());
  await restored.start();
  await restored.recoverWorkDelegations(f.space.id, localFallback);

  await expect(f.child.delegate(input)).rejects.toHaveProperty('code', 'BOT_WORK_DELEGATION_REFUSED');
  expect(f.state.sessions.size).toBe(2);
  expect(f.state.prompts).toHaveLength(count);
});

it('refuses a revoked project before reading the private work inbox', async () => {
  const f = await open();
  const { outcome } = await waitPending(f, request(f));
  await f.updateBot((bot) => ({ ...bot, projects: {} }));
  const before = f.state.requests.length;

  await expect(f.host.pullWorkDelegation(f.space.id, f.root.sessionId, localFallback))
    .rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });

  expect(f.state.requests.slice(before).filter(({ path }) => path.startsWith(BOT_WORK_SPACE_INBOX_ROUTE))).toEqual([]);
  expect(f.state.sessions.size).toBe(1);
  expect(f.state.prompts).toHaveLength(1);
  // A later user grant makes the retained pending request eligible again.
  await f.updateBot((bot) => ({ ...bot, projects: { [f.project.id]: 'read' } }));
  await f.host.recoverWorkDelegations(f.space.id, localFallback);
  expect(await outcome).toHaveProperty('value.promptDispatched', true);
});

it('refuses a different selected provider without allocating another Space or auxiliary', async () => {
  const f = await open();
  await f.updateBot((bot) => ({ ...bot,
    space: { ...bot.space, grants: [...bot.space.grants, { kind: 'custom', provider: 'other' }] },
  }));
  const input = request(f);
  input.parameters.model = 'other/chosen';
  delete input.parameters.variant;
  const { outcome } = await waitPending(f, input);

  await f.host.pullWorkDelegation(f.space.id, f.root.sessionId, localFallback);

  expect(await outcome).toHaveProperty('error.code', 'BOT_WORK_SCOPE_MISMATCH');
  expect(f.state.sessions.size).toBe(1);
  expect(f.state.prompts).toHaveLength(1);
  expect(f.state.allocations).toHaveLength(1);
});

it('stops the auxiliary prompt when the Space grant is revoked during native selection', async () => {
  const f = await open();
  const { outcome } = await waitPending(f, request(f));
  f.state.afterRequest = async (route) => {
    if (route.endsWith('/agent')) f.space.access = 'needs_access';
  };

  await expect(f.host.pullWorkDelegation(f.space.id, f.root.sessionId, localFallback))
    .rejects.toMatchObject({ code: 'BOT_WORK_SPACE_UNAVAILABLE' });
  expect(f.state.sessions.size).toBe(2);
  expect(f.state.prompts).toHaveLength(1);
  expect(f.results.pending()).toHaveLength(1);
  f.state.afterRequest = async () => {};
  f.space.access = 'granted';
  await f.host.recoverWorkDelegations(f.space.id, localFallback);
  expect(await outcome).toHaveProperty('error');
});

it('keeps the existing root-to-main collector working independently of the auxiliary follower', async () => {
  const f = await open();
  const { outcome } = await waitPending(f, request(f));
  await f.host.pullWorkDelegation(f.space.id, f.root.sessionId, localFallback);
  expect(await outcome).toHaveProperty('value.resultDelivery.status', 'pending');
  const delivered = Promise.withResolvers();
  f.controls.afterExecution = async (operation) => { if (operation === 'main-result-deliver') delivered.resolve(); };
  f.state.active = {};
  f.state.messages = [
    { id: 'idle_done', type: 'idle', outcome: 'succeeded', time: { created: 2 } },
    { id: 'msg_answer', type: 'assistant', content: [{ type: 'text', text: 'Calculator addition explained.' }], time: { created: 1 } },
  ];

  await f.results.processPayload({ type: 'session.status', properties: {
    sessionID: f.root.sessionId, status: { type: 'idle' },
  } }, f.space.id);
  await delivered.promise;
  await f.results.stop();

  expect([...f.synthetic.values()]).toMatchObject([{ text: expect.stringContaining('Calculator addition explained.'),
    metadata: { sessionID: f.root.sessionId }, resume: true }]);
  expect(f.results.pending()).toEqual([expect.objectContaining({ parentSessionId: f.root.sessionId })]);
});
