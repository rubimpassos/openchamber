import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { fixture } from './split-owner-agent.test-support.js';
import { botBoundaryError } from '../agent-server/bot-service-contract.js';

it.each(['read', 'pr', 'merge'])('creates read-only agent work with %s project access and exact native ownership', async (access) => {
  const f = await fixture();
  Object.assign(f.project, { label: 'Registered work project' });
  f.bot.projects.work = access;
  const { outcome } = await f.start();
  await f.owner.wake(f.main.sessionId);
  await f.owner.drain();

  const { value, error } = await outcome;
  expect(error).toBeUndefined();
  expect(value).toMatchObject({ projectId: f.project.id, directory: f.project.path,
    promptDispatched: true, dispatchedAsCommand: false, resultDelivery: { status: 'pending' } });
  expect(await f.work.read(value.sessionId)).toEqual({
    sessionId: value.sessionId, directory: f.project.path, projectId: f.project.id, botId: f.bot.id,
    mainSessionId: f.main.sessionId, parentSessionId: f.main.sessionId, role: 'work',
    agent: { projectDirectory: f.project.path },
  });
  expect(f.state.prompts).toMatchObject([{ sessionId: value.sessionId, id: `msg_${value.sessionId.slice(4)}`,
    text: '/read Agent context', directory: f.project.path }]);
  expect(f.sessions.get(value.sessionId)).toMatchObject({
    metadata: { openchamber: { automation: { source: 'bot', role: 'work',
      botId: f.bot.id, projectId: f.project.id, mainSessionId: f.main.sessionId } } },
  });
  expect(f.sessions.get(value.sessionId).parentID).toBeUndefined();
  const permissions = f.state.prompts[0].permissions;
  expect(permissions).toContainEqual({ action: '*', resource: '*', effect: 'deny' });
  expect(permissions.filter(({ effect, action }) => effect === 'allow'
    && ['edit', 'apply_patch', 'shell'].includes(action))).toEqual([]);
  expect(await f.results.pending()).toMatchObject([{ sessionId: value.sessionId, parentSessionId: f.main.sessionId }]);
});

it('preserves the canonical agent address separately from its registered project after reconstruction', async () => {
  const f = await fixture();
  const canonical = f.project.path;
  const alias = path.join(f.root, 'registered-link');
  await fs.symlink(canonical, alias);
  f.project.path = alias;
  const { outcome } = await f.start();
  await f.owner.recover();
  await f.owner.drain();

  const { value } = await outcome;
  expect(value).toMatchObject({ directory: canonical, promptDispatched: true });
  await f.owner.stop();
  await f.build().recover();
  await f.owner.drain();
  expect(await f.work.read(value.sessionId)).toMatchObject({
    directory: canonical, agent: { projectDirectory: alias }, projectId: f.project.id,
  });
  await expect(f.work.dispatchBackend(value.sessionId)).rejects.toMatchObject({ code: 'BOT_WORK_SOURCE_UNAVAILABLE' });
  await expect(f.work.admit({ action: 'session.create', callerSessionId: f.main.sessionId,
    contextSessionId: f.main.sessionId, input: { projectId: f.project.id, prompt: 'Read' } }))
    .rejects.toMatchObject({ code: 'BOT_WORK_PLACEMENT_UNAVAILABLE' });
  expect(f.state.prompts).toHaveLength(1);
});

it('replays the original acknowledged agent result after a lost settlement and reconstruction', async () => {
  const f = await fixture();
  const { outcome } = await f.start();
  f.controls.afterExecution = async (operation) => {
    if (operation === 'main-create-settle') throw botBoundaryError('BOT_EXECUTION_FAILED', 503);
  };
  await f.owner.recover();
  await expect(f.owner.drain()).rejects.toBeInstanceOf(AggregateError);
  const { value } = await outcome;
  const binding = await f.work.read(value.sessionId);
  await f.owner.stop();
  f.controls.afterExecution = null;
  await f.build().recover();
  await f.owner.drain();

  const settlements = f.requests.filter(({ operation }) => operation === 'main-create-settle').map(({ input }) => input);
  expect(settlements).toHaveLength(2);
  expect(settlements[1]).toEqual(settlements[0]);
  expect(await f.work.read(value.sessionId)).toEqual(binding);
  expect(f.state.prompts).toHaveLength(1);
  expect(f.state.calls.filter(({ operation }) => operation === 'native-work-create')).toHaveLength(1);
});

it.each(['create', 'prompt'])('retains %s uncertainty under its allocated ID without replaying creation', async (failure) => {
  const f = await fixture();
  const { outcome } = await f.start();
  f.controls.dropCreate = failure === 'create';
  f.state.dropPrompt = failure === 'prompt';
  await f.owner.recover();
  await f.owner.drain();
  expect(await outcome).toMatchObject({ error: { code: 'BOT_WORK_CREATE_OUTCOME_UNKNOWN', state: 'outcome-unknown' } });
  const files = await fs.readdir(path.join(f.dataDir, 'bots/work-session-agent-allocations'));
  const allocations = await Promise.all(files.filter((file) => file.endsWith('.json'))
    .map(async (file) => JSON.parse(await fs.readFile(path.join(f.dataDir, 'bots/work-session-agent-allocations', file), 'utf8'))));
  const allocatedId = allocations[0].allocation.owner.sessionId;
  expect(allocations).toMatchObject([{ allocation: { request: { sessionId: f.main.sessionId,
    callId: 'call_agent1' }, owner: { kind: 'native-session', botId: f.bot.id } }, project: f.project }]);
  expect(f.created.filter(({ id }) => id === allocatedId)).toHaveLength(1);
  expect(await f.work.read(allocatedId)).toBeNull();
  await f.owner.stop();
  f.controls.dropCreate = false; f.state.dropPrompt = false;
  await f.restart();
  await f.build().recover();
  await f.owner.drain();
  expect(f.state.calls.filter(({ operation }) => operation === 'native-work-create')).toHaveLength(1);
  expect(f.state.prompts).toHaveLength(failure === 'prompt' ? 1 : 0);
  expect(await f.results.pending()).toEqual([]);
});

it.each(['bot', 'work grant', 'setup grant', 'registration', 'isolation'])(
  'refuses changed %s at work admission without creating or substituting a Space', async (change) => {
    const f = await fixture();
    const { outcome } = await f.start();
    f.state.beforeWorkProjects = async () => {
      if (change === 'bot') f.bot.enabled = false;
      if (change === 'work grant') delete f.bot.projects.work;
      if (change === 'setup grant') delete f.bot.projects.selected;
      if (change === 'registration') f.projects.push({ ...f.project });
      if (change === 'isolation') f.bot.isolated = true;
    };
    await f.owner.recover();
    await f.owner.drain().catch((error) => { expect(error).toBeInstanceOf(AggregateError); });
    expect(f.state.calls.filter(({ operation }) => operation === 'native-work-create')).toEqual([]);
    expect(f.state.prompts).toEqual([]);
    expect(await f.work.list()).toEqual([]);
    f.state.beforeWorkProjects = async () => {};
    f.bot.enabled = true; f.bot.isolated = false;
    f.bot.projects = { selected: 'read', work: 'read' };
    f.projects.splice(2);
    await f.owner.recover();
    await f.owner.drain();
    expect(await outcome).toMatchObject({ error: { code: change === 'isolation'
      ? 'BOT_WORK_SCOPE_MISMATCH' : 'BOT_PROJECT_ACCESS_REQUIRED' } });
    expect(f.state.prompts).toEqual([]);
  });

it.each(['Space ID', 'Space directory', 'stale agent registration'])('refuses %s through ordinary scope checks', async (scope) => {
  const f = await fixture();
  const { outcome } = await f.start();
  if (scope === 'Space ID') f.state.claimWorkIds = true;
  if (scope === 'Space directory') f.project.path = '/spaces/abcdef123456/project';
  if (scope === 'stale agent registration') f.settings.projects = [f.settings.projects[0]];
  await f.owner.recover();
  await f.owner.drain();

  expect(await outcome).toHaveProperty('error.code', scope === 'stale agent registration'
    ? 'BOT_PROJECT_ACCESS_REQUIRED' : 'BOT_WORK_SCOPE_MISMATCH');
  expect(f.state.prompts).toEqual([]);
  expect(f.created).toHaveLength(1);
  expect(await f.work.list()).toEqual([]);
});

it('retains an interrupted allocation while stop drains the admitted native call', async () => {
  const f = await fixture();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.state.beforeRequest = async (operation) => {
    if (operation !== 'native-work-create') return;
    entered.resolve();
    await release.promise;
  };
  const { outcome } = await f.start();
  await f.owner.recover();
  await entered.promise;
  const stopping = f.owner.stop();
  release.resolve();
  await stopping;
  await f.build().recover();
  await f.owner.drain();

  expect(await outcome).toMatchObject({ error: { code: 'BOT_MAIN_CREATE_OUTCOME_UNKNOWN', state: 'outcome-unknown' } });
  expect(f.created).toHaveLength(1);
  expect(f.state.prompts).toEqual([]);
  expect(f.state.calls.filter(({ operation }) => operation === 'native-work-create')).toHaveLength(1);
});

it('retains missing prompt acknowledgement and never registers or sends another turn', async () => {
  const f = await fixture();
  f.state.acknowledge = false;
  const { outcome } = await f.start();
  await f.owner.recover();
  await f.owner.drain();

  const { value } = await outcome;
  expect(value).toMatchObject({ promptDispatched: false, promptError: expect.any(String),
    resultDelivery: { status: 'not-scheduled' } });
  expect(await f.work.read(value.sessionId)).toMatchObject({ directory: f.project.path });
  await f.owner.recover();
  await f.owner.drain();
  expect(f.state.prompts).toHaveLength(1);
  expect(await f.results.pending()).toEqual([]);
});

it.each(['allocation', 'binding'])('preserves ownership when %s persistence fails without replaying native creation', async (phase) => {
  const f = await fixture();
  const { outcome } = await f.start();
  const rename = fs.rename;
  const writing = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    const namespace = phase === 'allocation' ? 'work-session-agent-allocations' : 'work-sessions';
    if (path.dirname(to) === path.join(f.dataDir, 'bots', namespace)) throw new Error('Controlled work write failure');
    return rename(from, to);
  });
  try {
    await f.owner.recover();
    await f.owner.drain();
  } finally { writing.mockRestore(); }
  expect(await outcome).toMatchObject({ error: { state: 'outcome-unknown' } });
  expect(f.state.prompts).toHaveLength(phase === 'allocation' ? 0 : 1);
  expect(await f.work.list()).toEqual([]);
  await f.owner.stop();
  await f.build().recover();
  await f.owner.drain();
  expect(f.state.calls.filter(({ operation }) => operation === 'native-work-create')).toHaveLength(phase === 'allocation' ? 0 : 1);
});
