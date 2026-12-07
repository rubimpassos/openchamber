import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { fixture } from './split-work-create.test-support.js';
import { createBotWorkSessions } from './work-sessions.js';
import { KNOWLEDGE_ENTRY_KEYS, describeBotPurpose } from '../session-knowledge/runtime.js';
import { BOT_WORK_GUIDANCE } from '../session-lead/bot-guidance.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';

it('creates captured Space work through the real main consumer and delivers its native result', async () => {
  const f = await fixture();
  const { outcome } = await f.start();
  await f.build().pull(f.bot.id);
  const { value: result, error } = await outcome;
  expect(error).toBeUndefined();
  expect(result).toMatchObject({ directory: f.space.directory, projectId: f.project.id, title: 'Space work',
    model: { providerID: 'catalog', modelID: 'chosen' }, agent: 'build', variant: 'high',
    promptDispatched: true, dispatchedAsCommand: false, resultDelivery: { status: 'pending' } });
  expect(f.state.atCreate).toEqual(await f.work.read(result.sessionId));
  expect(f.state.atCreate).toMatchObject({ role: 'work', mainSessionId: f.main.sessionId,
    parentSessionId: f.main.sessionId, botId: f.bot.id, projectId: f.project.id,
    space: { rootSessionId: result.sessionId, spaceId: f.space.id, hostDirectory: f.project.path } });
  expect(f.state.prompts).toEqual([expect.objectContaining({
    sessionId: result.sessionId, id: `msg_${result.sessionId.slice(4)}`, text: '/review Space context', knowledge: true,
    metadata: { openchamber: { promptedBy: { sessionID: f.main.sessionId } } },
    instructions: expect.arrayContaining([[KNOWLEDGE_ENTRY_KEYS.botPurpose, describeBotPurpose(f.bot)],
      [KNOWLEDGE_ENTRY_KEYS.lead, BOT_WORK_GUIDANCE]]),
    record: expect.objectContaining({ location: { directory: f.space.directory }, agent: 'build',
      model: { providerID: 'catalog', id: 'chosen', variant: 'high' },
      metadata: { openchamber: { lead: expect.any(Object), workTitle: { title: 'Space work', by: 'user' },
        automation: { source: 'bot', role: 'work', botId: f.bot.id, projectId: f.project.id, mainSessionId: f.main.sessionId } } },
      permissions: expect.arrayContaining([{ action: '*', resource: '*', effect: 'deny' },
        { action: 'question', resource: '*', effect: 'allow' }]) }),
  })]);
  expect(f.state.sessions.get(result.sessionId)).not.toHaveProperty('parentID');
  expect(f.state.allocations).toMatchObject([{ source: { kind: 'project', directory: f.project.path },
    input: { grants: [{ kind: 'custom', provider: 'catalog' }] } }]);
  expect(f.state.catalog.every((read) => read.directory === f.project.path)).toBe(true);
  expect(f.requests.filter(({ operation }) => operation === 'session-select')).toMatchObject([{ input: {
    projectId: f.project.id, model: { providerID: 'catalog', modelID: 'upstream' }, agent: 'build', variant: 'high',
  } }]);
  expect(f.state.requests.every((request) => request.spaceId === f.space.id
    && decodeURIComponent(request.headers['x-opencode-directory']) === f.space.directory)).toBe(true);
  expect(f.state.requests.filter((request) => request.path === '/api/config/snippets/expand'))
    .toMatchObject([{ headers: { 'x-opencode-directory-encoding': 'uri' } }]);
  expect(await f.results.pending()).toMatchObject([{ parentSessionId: f.main.sessionId, sessionId: result.sessionId, afterIdleId: null }]);

  const delivered = Promise.withResolvers();
  f.controls.afterExecution = async (operation) => { if (operation === 'main-result-deliver') delivered.resolve(); };
  f.state.active = {};
  f.state.messages = [
    { id: 'idle_done', type: 'idle', outcome: 'succeeded', time: { created: 2 } },
    { id: 'msg_answer', type: 'assistant', content: [{ type: 'text', text: 'Space answer' }], time: { created: 1 } },
  ];
  await f.results.processPayload({ type: 'session.status', properties: { sessionID: result.sessionId, status: { type: 'idle' } } }, f.space.id);
  await delivered.promise;
  await f.results.stop();
  expect([...f.synthetic.values()]).toMatchObject([{ text: expect.stringContaining('Space answer'),
    metadata: { source: 'openchamber-session', sessionID: result.sessionId, state: 'completed' }, delivery: 'steer', resume: true }]);
  await f.build().recover();
  expect(f.state.allocations).toHaveLength(1);
  expect(f.state.prompts).toHaveLength(1);
});

it('refuses changed isolation after Space allocation without starting agent work', async () => {
  const f = await fixture();
  const { outcome } = await f.start();
  f.state.beforePlacement = async () => { f.bot.isolated = false; };
  await f.build().pull(f.bot.id);
  expect(await outcome).toMatchObject({ error: { code: 'BOT_WORK_SCOPE_MISMATCH' } });
  expect(f.state.allocations).toHaveLength(1);
  expect(f.requests.filter(({ operation }) => operation === 'native-work-create')).toEqual([]);
  expect(f.state.prompts).toEqual([]);
});

it('uses authenticated project defaults when the main omits selection', async () => {
  const f = await fixture();
  const { outcome } = await f.start({ model: undefined, agent: undefined, variant: undefined });
  await f.build().pull(f.bot.id);
  expect(await outcome).toMatchObject({ value: { model: { providerID: 'catalog', modelID: 'chosen' }, agent: 'build' } });
  expect(f.requests.filter(({ operation }) => operation === 'session-select')).toMatchObject([{ input: { projectId: f.project.id } }]);
  expect(f.state.prompts).toHaveLength(1);
});

it.each(['openchamber/auto', 'other/chosen', 'catalog/missing', 'malformed'])('refuses selection %s without allocating work', async (model) => {
  const f = await fixture();
  const { outcome } = await f.start({ model });
  await f.build().pull(f.bot.id);
  expect(await outcome).toHaveProperty('error');
  expect(f.state.allocations).toEqual([]);
  expect(await f.work.list()).toEqual([]);
  expect(f.state.prompts).toEqual([]);
});

it('rejects a selection reply changing an explicitly requested provider even when both have grants', async () => {
  const f = await fixture();
  f.bot.space.grants.push({ kind: 'custom', provider: 'other' });
  const reply = f.controls.reply;
  f.controls.reply = (operation, input) => operation === 'session-select'
    ? { projectId: f.project.id, selection: { providerID: 'other', modelID: 'chosen', agent: 'build' } } : reply(operation, input);
  const { outcome } = await f.start();
  await f.build().pull(f.bot.id);
  expect(await outcome).toMatchObject({ error: { code: 'BOT_WORK_SCOPE_MISMATCH' } });
  expect(f.state.allocations).toEqual([]);
});

it.each(['create', 'instructions', 'prompt', 'identity'])('retains exact %s uncertainty across consumer reconstruction', async (fault) => {
  const f = await fixture(); f.state.fault = fault;
  const { outcome } = await f.start();
  await f.build().pull(f.bot.id);
  expect(await outcome).toMatchObject({ error: { code: 'BOT_MAIN_CREATE_OUTCOME_UNKNOWN', state: 'outcome-unknown' } });
  const [binding] = await f.work.list();
  expect(binding).toMatchObject({ sessionId: f.state.atCreate.sessionId, directory: f.space.directory });
  await f.build().recover();
  expect(await f.work.read(binding.sessionId)).toEqual(binding);
  expect(f.state.allocations).toHaveLength(1);
  expect(f.state.sessions.size).toBe(1);
  expect(f.state.prompts).toHaveLength(fault === 'prompt' ? 1 : 0);
  expect(await f.results.pending()).toEqual([]);
});

it('retains an allocated Space after provisioning fails and never substitutes another backend', async () => {
  const f = await fixture(); f.state.fault = 'placement';
  const { outcome } = await f.start();
  await f.build().pull(f.bot.id);
  expect(await outcome).toMatchObject({ error: { state: 'outcome-unknown' } });
  const files = await fs.readdir(path.join(f.dataDir, 'bots/work-space-placement'));
  const record = JSON.parse(await fs.readFile(path.join(f.dataDir, 'bots/work-space-placement', files.find((file) => file.endsWith('.json'))), 'utf8'));
  expect(record).toMatchObject({ state: 'unavailable', capture: { spaceId: f.space.id, directory: f.space.directory },
    rootSessionId: expect.stringMatching(/^ses_/) });
  f.state.fault = null;
  await f.build().recover();
  expect(f.state.allocations).toHaveLength(1);
  expect(f.state.requests).toEqual([]);
});

it.each(['project', 'bot', 'registration', 'Space'])('refuses %s authority revoked after permission refresh and before the first prompt', async (kind) => {
  const f = await fixture();
  f.state.afterRequest = async (route) => {
    if (!route.endsWith('/agent')) return;
    if (kind === 'project') f.bot.projects = {};
    if (kind === 'bot') f.bot.enabled = false;
    if (kind === 'registration') f.projects.splice(0);
    if (kind === 'Space') f.space.access = 'needs_access';
  };
  const { outcome } = await f.start();
  const pulling = f.build().pull(f.bot.id);
  // Revoked main grants also prevent acknowledgement; recovery can settle later.
  if (kind === 'Space') await pulling;
  else await expect(pulling).rejects.toBeInstanceOf(AggregateError);
  expect(f.state.prompts).toEqual([]);
  expect(f.state.sessions.size).toBe(1);
  expect(await f.results.pending()).toEqual([]);
  const [binding] = await f.work.list();
  const receipt = JSON.parse(await fs.readFile(path.join(f.dataDir, 'bots/main-create-receipts',
    `${digestMutationInput({ sessionId: f.main.sessionId, callId: 'call_split1' })}.json`), 'utf8'));
  expect(receipt).toMatchObject({ state: 'settled', reply: { ok: false, error: { state: 'outcome-unknown' } } });
  expect(binding.space.spaceId).toBe(f.space.id);
  f.bot.enabled = true; f.bot.projects = { [f.project.id]: 'read' };
  f.projects.splice(0, f.projects.length, f.project); f.space.access = 'granted';
  await f.build().recover();
  expect(await outcome).toHaveProperty('error');
  expect(f.state.allocations).toHaveLength(1);
});

it('reports missing prompt acknowledgement without registering a result', async () => {
  const f = await fixture(); f.state.fault = 'acknowledgement';
  const { outcome } = await f.start();
  await f.build().pull(f.bot.id);
  expect(await outcome).toMatchObject({ value: { sessionId: f.state.atCreate.sessionId,
    promptDispatched: false, promptError: expect.any(String), resultDelivery: { status: 'not-scheduled' } } });
  expect(f.state.prompts).toHaveLength(1);
  expect(await f.results.pending()).toEqual([]);
});

it('keeps running work and reports a failed collector write as not scheduled', async () => {
  const f = await fixture();
  const { outcome } = await f.start();
  const rename = fs.rename;
  const write = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to === path.join(f.dataDir, 'dispatch-results.json')) throw new Error('Controlled collector storage failure');
    return rename(from, to);
  });
  try { await f.build().pull(f.bot.id); }
  finally { write.mockRestore(); }
  expect(await outcome).toMatchObject({ value: { promptDispatched: true,
    resultDelivery: { status: 'not-scheduled', reason: expect.stringContaining('Controlled collector storage failure') } } });
  expect(f.state.prompts).toHaveLength(1);
  expect(await f.work.list()).toHaveLength(1);
  expect(await f.results.pending()).toEqual([]);
  await f.build().recover();
  expect(f.state.prompts).toHaveLength(1);
});

it('retains the work identity when cancellation interrupts selection writes', async () => {
  const f = await fixture(); const controller = new AbortController();
  f.state.afterRequest = async (route) => { if (route.endsWith('/agent')) controller.abort(new Error('Owner stopped')); };
  const { outcome } = await f.start();
  await expect(f.build().pull(f.bot.id, { signal: controller.signal })).rejects.toBeInstanceOf(AggregateError);
  expect(f.state.sessions.size).toBe(1);
  expect(f.state.prompts).toEqual([]);
  expect(await f.work.list()).toHaveLength(1);
  await f.build().recover();
  expect(await outcome).toMatchObject({ error: { state: 'outcome-unknown' } });
  expect(f.state.allocations).toHaveLength(1);
});

it('leaves ordinary split control unavailable and the local admission path unchanged', async () => {
  const f = await fixture();
  const request = { action: 'session.create', input: { projectId: f.project.id, prompt: 'Read' },
    callerSessionId: f.main.sessionId, contextSessionId: f.main.sessionId };
  await expect(f.work.admit(request)).rejects.toMatchObject({ code: 'BOT_WORK_PLACEMENT_UNAVAILABLE' });
  f.bot.isolated = false;
  const local = createBotWorkSessions({ ...f.workOptions, separated: false });
  const admitted = await local.admit(request);
  expect(admitted.creation.place).toBeUndefined();
  expect(admitted.creation.allocation.sessionId).toMatch(/^ses_/);
  expect(f.state.allocations).toEqual([]);
});
