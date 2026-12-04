import fs from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterEach, expect, it } from 'vitest';
import { createWorkFixture } from './work-sessions.test-support.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { createBotStore } from './store.js';

const fixtures = [];
afterEach(async () => { for (const fixture of fixtures.splice(0)) await fixture.close(); });
const fixture = async (options) => { const value = await createWorkFixture(options); fixtures.push(value); return value; };
const open = async (f, projectId = 'alpha') => {
  const { session: main } = await f.chats.ensureMain('bot');
  return f.call(main.sessionId, 'session.create', { projectId, prompt: `Read ${projectId}.` });
};
const permits = (rules, action) => rules.filter((rule) => rule.action === '*' || rule.action === action).at(-1)?.effect;

it('opens two independent project roots, persists their scope before prompting, and delivers each native result to the main chat', async () => {
  const f = await fixture();
  const { session: main } = await f.chats.ensureMain('bot');
  const bindingsAtPrompt = [];
  const bindingsAtCreate = [];
  f.onCreate(async (record) => {
    bindingsAtCreate.push(await f.chats.work.read(record.id));
  });
  f.sessionService.setDispatchAdmission(async (input) => {
    bindingsAtPrompt.push(await f.chats.work.read(input.sessionId));
    await f.chats.work.admitDispatch(input);
  });

  const roots = await Promise.all(['alpha', 'beta'].map((projectId) =>
    f.call(main.sessionId, 'session.create', { action: 'session.create', projectId, prompt: `Read ${projectId}.`, returnResult: true })));

  expect(new Set(roots.map((root) => root.sessionId)).size).toBe(2);
  for (const [index, root] of roots.entries()) {
    const projectId = ['alpha', 'beta'][index];
    const record = f.records.get(root.sessionId);
    expect(record.parentID).toBeUndefined();
    expect(record.metadata.openchamber).toMatchObject({ lead: { at: expect.any(Number) },
      automation: { source: 'bot', role: 'work', botId: 'bot', projectId, mainSessionId: main.sessionId } });
    expect(record.metadata.openchamber.kind).toBeUndefined();
    expect(bindingsAtPrompt).toContainEqual(expect.objectContaining({ sessionId: root.sessionId, projectId, directory: root.directory }));
    expect(bindingsAtCreate).toContainEqual(expect.objectContaining({ sessionId: root.sessionId, projectId, directory: root.directory }));
    expect(root.resultDelivery.status).toBe('pending');
    expect(permits(record.permissions, 'shell')).toBe('deny');
    expect(permits(record.permissions, 'subagent')).toBe('deny');
    expect(permits(record.permissions, 'openchamber_render')).toBe('allow');
    const delivered = await f.complete(root.sessionId, `${projectId} answer`, main.sessionId);
    expect(delivered).toMatchObject({ sessionId: main.sessionId, resume: true,
      metadata: { source: 'openchamber-session', sessionID: root.sessionId, state: 'completed' } });
    expect(delivered.text).toContain(`${projectId} answer`);
  }
  expect((await f.call(main.sessionId, 'session.list', { mine: true })).sessions.map((session) => session.id).sort())
    .toEqual(roots.map((root) => root.sessionId).sort());
  expect((await f.call(main.sessionId, 'session.list', { projectId: 'beta' })).sessions.map((session) => session.id))
    .toEqual([roots[1].sessionId]);
  const legacy = createBotStore({ projectsDirPath: path.join(f.root, 'projects') });
  expect((await legacy.read('alpha')).items).toEqual([]);
  expect((await legacy.read('beta')).items).toEqual([]);
});

it('keeps native work chat and page answers independent and bounds an ownWork auxiliary to its work root', async () => {
  const f = await fixture();
  const alpha = await open(f);
  const beta = await open(f, 'beta');
  const pageWaiting = f.waitForPage(alpha.sessionId);
  const rendering = f.call(alpha.sessionId, 'render.page', { ui: 'root = Text("Choose the scope")', awaitAnswer: true },
    { contextCallId: 'call_alpha' });
  await pageWaiting;
  expect((await f.call(alpha.sessionId, 'session.status', { sessionId: alpha.sessionId })).sessionStatus).toEqual({ type: 'waiting' });
  expect((await f.call(beta.sessionId, 'session.status', { sessionId: beta.sessionId })).sessionStatus).toEqual({ type: 'busy' });

  await request(f.app).post(`/api/session/${beta.sessionId}/prompt`).send({ text: 'Continue beta' }).expect(200);
  await request(f.app).post('/api/openchamber/render/answer')
    .send({ sessionId: beta.sessionId, callId: 'call_alpha', summary: 'Wrong chat', data: {} }).expect(404);
  await request(f.app).post('/api/openchamber/render/answer')
    .send({ sessionId: alpha.sessionId, callId: 'call_alpha', summary: 'Read only', data: { scope: 'read', note: 'Keep it small' } }).expect(200);
  expect(await rendering).toMatchObject({ answer: { answered: true, summary: 'Read only', data: { scope: 'read', note: 'Keep it small' } } });
  await expect(f.call(alpha.sessionId, 'render.page', { ui: 'root = Text("Later")', answerLater: true },
    { contextCallId: 'call_later' })).rejects.toMatchObject({ statusCode: 403 });

  const child = await f.call(alpha.sessionId, 'session.create', { prompt: 'Read one file.', ownWork: true });
  expect(f.records.get(child.sessionId).metadata.openchamber).toMatchObject({ kind: 'operator-child', parentID: alpha.sessionId });
  expect(await f.call(alpha.sessionId, 'session.list', { mine: true })).toMatchObject({
    limit: null, sessions: [{ id: child.sessionId, status: { type: 'busy' } }],
  });
  const main = (await f.chats.ensureMain('bot')).session;
  expect((await f.call(main.sessionId, 'session.list', { mine: true })).sessions.map((session) => session.id).sort())
    .toEqual([alpha.sessionId, beta.sessionId].sort());
  await expect(f.call(child.sessionId, 'render.page', { ui: 'root = Text("Ask")', awaitAnswer: true },
    { contextCallId: 'call_child' })).rejects.toMatchObject({ statusCode: 403 });
  await expect(f.call(child.sessionId, 'session.create', { prompt: 'Another child', ownWork: true })).rejects.toMatchObject({ statusCode: 403 });
  expect(await f.complete(child.sessionId, 'Auxiliary answer', alpha.sessionId)).toMatchObject({ sessionId: alpha.sessionId });
});

it('keeps the captured work directory and auxiliary ownership when generic session actions are requested', async () => {
  const f = await fixture();
  const root = await open(f);
  const auxiliary = await f.call(root.sessionId, 'session.create', { prompt: 'Read one file.', ownWork: true });
  await request(f.app).post(`/api/session/${root.sessionId}/move`).send({ directory: '/elsewhere' }).expect(403);
  await expect(f.service.execute('session.moveToWorktree', { sessionId: root.sessionId, worktree: 'elsewhere' }))
    .rejects.toMatchObject({ statusCode: 403, code: 'BOT_WORK_SCOPE_MISMATCH' });
  await request(f.app).patch(`/api/session/${auxiliary.sessionId}`).send({ permissions: [] }).expect(403);
  await request(f.app).post(`/api/openchamber/sessions/${auxiliary.sessionId}/metadata`).send({}).expect(403);
  await request(f.app).patch(`/api/session/${root.sessionId}`).send({ title: 'New title' }).expect(204);
});

it('creates a work root at its recorded Space and returns its result to the main chat', async () => {
  const f = await fixture({ isolated: true, withSpace: true });
  const main = (await f.chats.ensureMain('bot')).session;
  f.onCreate(async () => { await f.editBot({ projects: { alpha: 'pr', beta: 'pr' } }); });

  const work = await f.call(main.sessionId, 'session.create', { projectId: 'alpha', prompt: 'Read the catalog.' });

  expect(work).toMatchObject({ directory: f.spaceDirectory, promptDispatched: true, resultDelivery: { status: 'pending' } });
  expect(f.spaceRequests).toContainEqual(expect.objectContaining({ id: f.spaceId, method: 'POST', path: `/api/session/${work.sessionId}/prompt` }));
  expect(f.prompts).toEqual([expect.objectContaining({ sessionId: work.sessionId, id: `msg_${work.sessionId.slice(4)}` })]);
  expect(permits(f.prompts[0].permissionsAtPrompt, 'edit')).toBe('allow');
  expect(f.instructions).toContainEqual({
    sessionId: work.sessionId, key: 'openchamber.bot-purpose', value: expect.stringContaining('Read the selected project.'),
  });
  expect(await f.call(main.sessionId, 'session.status', { sessionId: work.sessionId }))
    .toMatchObject({ directory: f.spaceDirectory, sessionStatus: { type: 'busy' } });
  const page = f.spacePages.wait({ sessionId: work.sessionId, callId: 'call_space', title: 'Choose a label', directory: f.spaceDirectory });
  await request(f.app).post('/api/openchamber/render/answer').send({
    sessionId: work.sessionId, callId: 'call_space', summary: 'Keep the label', data: { label: 'keep' },
  }).expect(200, { answered: true });
  expect(await page).toEqual({ answered: true, summary: 'Keep the label', data: { label: 'keep' } });
  await request(f.app).get(`/api/session/${work.sessionId}`).expect(403);
  await request(f.app).get(`/api/spaces/${f.spaceId}/session/${work.sessionId}`).expect(200);
  f.reopen();
  f.onWorkPending(({ sessionId }) => f.chats.work.pullDelegation(f.spaceId, sessionId, ({ parameters }) =>
    f.call(sessionId, 'session.create', parameters)));
  const input = { sessionId: work.sessionId, callId: 'call_aux', parameters: { prompt: 'Check one label.', ownWork: true } };
  const child = await f.spaceInbox.request(input);
  expect(child).toMatchObject({ directory: f.spaceDirectory, promptDispatched: true });
  expect(f.records.get(child.sessionId).metadata.openchamber).toMatchObject({ kind: 'operator-child', parentID: work.sessionId });
  expect(f.prompts.at(-1)).toMatchObject({ sessionId: child.sessionId, id: `msg_${child.sessionId.slice(4)}` });
  expect(permits(f.prompts.at(-1).permissionsAtPrompt, 'question')).toBe('deny');
  expect(permits(f.prompts.at(-1).permissionsAtPrompt, 'openchamber_secret')).toBe('deny');
  expect(await f.chats.work.read(child.sessionId)).toMatchObject({
    parentSessionId: work.sessionId, space: { rootSessionId: work.sessionId, spaceId: f.spaceId },
  });
  expect(await f.complete(child.sessionId, 'Label checked.', work.sessionId))
    .toMatchObject({ sessionId: work.sessionId, metadata: { sessionID: child.sessionId } });
  expect(await f.spaceInbox.request(input)).toEqual(child);
  const result = await f.complete(work.sessionId, 'Catalog reviewed.', main.sessionId);
  expect(result).toMatchObject({ sessionId: main.sessionId, metadata: { sessionID: work.sessionId, state: 'completed' } });
  expect(f.spaceRequests).toContainEqual(expect.objectContaining({ method: 'GET', path: expect.stringContaining(`/api/session/${work.sessionId}/message`) }));
});

it('admits the ordinary edit tool only in a placed work session with current correction access', async () => {
  const f = await fixture({ isolated: true, withSpace: true });
  const work = await open(f, 'beta');

  expect(permits(f.records.get(work.sessionId).permissions, 'edit')).toBe('allow');
  expect(permits(f.records.get(work.sessionId).permissions, 'openchamber_bot')).toBe('allow');
  expect(permits(f.records.get(work.sessionId).permissions, 'shell')).toBe('deny');
  await f.editBot({ projects: { beta: 'read' } });
  await f.chats.work.admitDispatch({ sessionId: work.sessionId, directory: f.spaceDirectory, operationId: 'next', payload: {} });
  expect(permits(f.records.get(work.sessionId).permissions, 'edit')).toBe('deny');
  expect(permits(f.records.get(work.sessionId).permissions, 'apply_patch')).toBe('deny');
  expect(permits(f.records.get(work.sessionId).permissions, 'openchamber_bot')).toBe('deny');
});

it('archives its own placed auxiliary through the child archive service and retains ordinary archive retries and collector events', async () => {
  const f = await fixture({ isolated: true, withSpace: true });
  const root = await open(f);
  const child = await f.call(root.sessionId, 'session.create', { prompt: 'Read one detail.', ownWork: true });
  await fs.mkdir(path.join(f.root, 'space-child'), { recursive: true });
  await fs.writeFile(path.join(f.root, 'space-child', 'sessions-archive.json'), JSON.stringify({ [child.sessionId]: null }));
  f.hostRequests.length = 0;

  expect(await f.call(root.sessionId, 'session.archive', { sessionId: child.sessionId }))
    .toEqual({ sessionId: child.sessionId, archived: true });

  expect(f.records.get(child.sessionId).time.archived).toEqual(expect.any(Number));
  expect(f.childArchives).toEqual([{ ids: [child.sessionId] }]);
  expect(f.childArchiveEvents).toEqual([{ id: child.sessionId, archivedAt: expect.any(Number) }]);
  expect(await f.call(root.sessionId, 'session.archive', { sessionId: child.sessionId }))
    .toEqual({ sessionId: child.sessionId, archived: true });
  expect(f.childArchives).toHaveLength(2);
  expect(f.hostRequests).toEqual([]);
});

it.each(['sibling', 'lineage', 'revoked'])('refuses archive of placed work with %s scope before any child archive write', async (change) => {
  const f = await fixture({ isolated: true, withSpace: true });
  const root = await open(f);
  const target = change === 'sibling' ? await open(f)
    : await f.call(root.sessionId, 'session.create', { prompt: 'Read one detail.', ownWork: true });
  if (change === 'lineage') f.records.get(target.sessionId).metadata.openchamber.parentID = 'ses_another';
  if (change === 'revoked') await f.editBot({ projects: { beta: 'read' } });
  f.hostRequests.length = 0;

  await expect(f.call(root.sessionId, 'session.archive', { sessionId: target.sessionId }))
    .rejects.toMatchObject({ statusCode: 403 });

  expect(f.childArchives).toEqual([]);
  expect(f.records.get(target.sessionId).time.archived).toBeUndefined();
  expect(f.hostRequests).toEqual([]);
});

it('reports a failed child archive without marking the auxiliary archived or retrying', async () => {
  const f = await fixture({ isolated: true, withSpace: true, archiveFails: true });
  const root = await open(f);
  const child = await f.call(root.sessionId, 'session.create', { prompt: 'Read one detail.', ownWork: true });

  await expect(f.call(root.sessionId, 'session.archive', { sessionId: child.sessionId }))
    .rejects.toMatchObject({ statusCode: 502 });

  expect(f.childArchives).toHaveLength(1);
  expect(f.records.get(child.sessionId).time.archived).toBeUndefined();
});

it.each([
  { archived: [], failedIds: [] },
  { archived: [{ id: 'ses_other', archivedAt: 1 }], failedIds: [] },
])('rejects an incomplete or mismatched child archive reply %j without replay', async (reply) => {
  const f = await fixture({ isolated: true, withSpace: true, childArchiveResult: () => reply });
  const root = await open(f);
  const child = await f.call(root.sessionId, 'session.create', { prompt: 'Read one detail.', ownWork: true });

  await expect(f.call(root.sessionId, 'session.archive', { sessionId: child.sessionId }))
    .rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });

  expect(f.childArchives).toHaveLength(1);
});

it('sends to owned placed work through the child session service and registers only its new answer', async () => {
  const f = await fixture({ isolated: true, withSpace: true });
  const main = (await f.chats.ensureMain('bot')).session;
  const work = await open(f);
  await f.complete(work.sessionId, 'First answer.', main.sessionId);
  const baseline = f.messages.get(work.sessionId).find((message) => message.type === 'idle').id;
  f.hostRequests.length = 0;

  const result = await f.call(main.sessionId, 'session.send', {
    sessionId: work.sessionId, prompt: 'Continue the review.', model: 'test/next',
    agent: 'plan', variant: 'high', returnResult: true,
  });

  expect(result).toMatchObject({ sessionId: work.sessionId, directory: f.spaceDirectory,
    promptDispatched: true, model: { providerID: 'test', modelID: 'next' },
    agent: 'plan', variant: 'high', resultDelivery: { status: 'pending' } });
  expect(result.baselineIdleRecordId).toBeUndefined();
  expect(f.childSends).toEqual([{ sessionId: work.sessionId, body: {
    directory: f.spaceDirectory, prompt: 'Continue the review.', model: 'test/next',
    agent: 'plan', variant: 'high', promptedBySessionId: main.sessionId,
  } }]);
  expect(f.prompts.at(-1)).toMatchObject({ sessionId: work.sessionId, text: 'Continue the review.',
    metadata: { openchamber: { promptedBy: { sessionID: main.sessionId } } } });
  expect(f.records.get(work.sessionId).model).toMatchObject({ providerID: 'test', id: 'next', variant: 'high' });
  expect(f.results.pending().find((entry) => entry.sessionId === work.sessionId)).toMatchObject({
    parentSessionId: main.sessionId, afterIdleId: baseline,
  });
  expect(f.hostRequests.filter(({ path: route }) => route === '/api/session' || route.includes(work.sessionId))).toEqual([]);
  const delivered = await f.complete(work.sessionId, 'Second answer.', main.sessionId);
  expect(delivered.text).toContain('Second answer.');
  expect(delivered.text).not.toContain('First answer.');
});

it.each(['revoked', 'directory', 'provider', 'auto'])('refuses placed send with %s access or selection before the child send service runs', async (change) => {
  const f = await fixture({ isolated: true, withSpace: true });
  const main = (await f.chats.ensureMain('bot')).session;
  const work = await open(f);
  if (change === 'revoked') await f.editBot({ projects: { beta: 'read' } });
  if (change === 'directory') f.records.get(work.sessionId).location.directory = '/elsewhere';
  const before = f.prompts.length;

  const input = { sessionId: work.sessionId, prompt: 'Continue.' };
  if (change === 'provider') input.model = 'other/model';
  if (change === 'auto') input.model = 'openchamber/auto';
  await expect(f.call(main.sessionId, 'session.send', input))
    .rejects.toMatchObject({ code: change === 'revoked' ? 'BOT_PROJECT_ACCESS_REQUIRED' : 'BOT_WORK_SCOPE_MISMATCH' });

  expect(f.childSends).toEqual([]);
  expect(f.prompts).toHaveLength(before);
});

it.each([
  { sessionId: 'ses_other' }, { directory: '/elsewhere' },
  { promptDispatched: 'true' }, { baselineIdleRecordId: 42 },
])('rejects an invalid child send reply %j without replay or result registration', async (reply) => {
  const f = await fixture({ isolated: true, withSpace: true, childSendResult: (result) => ({ ...result, ...reply }) });
  const main = (await f.chats.ensureMain('bot')).session;
  const work = await open(f);
  const pending = structuredClone(f.results.pending());

  await expect(f.call(main.sessionId, 'session.send', {
    sessionId: work.sessionId, prompt: 'Continue.', returnResult: true,
  })).rejects.toBeInstanceOf(Error);

  expect(f.childSends).toHaveLength(1);
  expect(f.prompts.filter(({ sessionId }) => sessionId === work.sessionId)).toHaveLength(2);
  expect(f.results.pending()).toEqual(pending);
});

it.each([
  ['ungranted project', { projectId: 'other' }],
  ['caller-selected directory', { directory: '/another-project' }],
  ['worktree allocation', { worktree: 'unbounded' }],
  ['permission injection', { permissions: [{ action: '*', effect: 'allow' }] }],
  ['metadata injection', { metadata: { openchamber: { automation: { source: 'bot', role: 'work' } } } }],
  ['suppressed delivery', { returnResult: false }],
])('refuses %s before creating a work root', async (_name, input) => {
  const f = await fixture();
  const { session: main } = await f.chats.ensureMain('bot');
  await expect(f.call(main.sessionId, 'session.create', { projectId: 'alpha', prompt: 'Read.', ...input })).rejects.toBeInstanceOf(Error);
  expect(f.prompts).toEqual([]);
  expect([...f.records.keys()]).toEqual([main.sessionId]);
});

it('retains private authority after metadata removal and refuses sibling scope, caller substitution and publication controls', async () => {
  const f = await fixture();
  const alpha = await open(f);
  const beta = await open(f, 'beta');
  f.records.get(alpha.sessionId).metadata = {};
  for (const [action, input, options] of [
    ['session.send', { sessionId: beta.sessionId, prompt: 'Cross scope' }],
    ['session.create', { projectId: 'beta', prompt: 'Cross project', ownWork: true }],
    ['session.send', { sessionId: beta.sessionId, prompt: 'Wrong caller' }, { contextSessionId: beta.sessionId }],
    ['workflow.run', {}], ['schedule.create', {}], ['session.moveToWorktree', { worktree: 'elsewhere' }],
  ]) await expect(f.call(alpha.sessionId, action, input, options)).rejects.toMatchObject({ statusCode: 403 });
  const before = f.prompts.length;
  await f.call(alpha.sessionId, 'session.send', { sessionId: alpha.sessionId, prompt: 'Keep reading.' });
  expect(f.prompts.slice(before)).toMatchObject([{ sessionId: alpha.sessionId, text: 'Keep reading.' }]);
  const impostor = 'ses_impostor';
  f.records.set(impostor, { ...f.records.get(beta.sessionId), id: impostor });
  await expect(f.call(impostor, 'session.create', { projectId: 'beta', prompt: 'Unbound marker.' })).rejects.toMatchObject({ statusCode: 403 });
});

it.each(['revoked', 'isolated'])('refuses native and queued/service inference when the bound project becomes %s', async (change) => {
  const f = await fixture();
  const alpha = await open(f);
  await f.editBot(change === 'revoked' ? { projects: { beta: 'read' } } : { isolated: true });
  const before = f.prompts.length;
  await request(f.app).post(`/api/session/${alpha.sessionId}/prompt`).send({ text: 'Must not run' }).expect(change === 'revoked' ? 403 : 501);
  await request(f.app).post(`/api/session/${alpha.sessionId}/compact`).send({}).expect(change === 'revoked' ? 403 : 501);
  await request(f.app).post(`/api/experimental/session/${alpha.sessionId}/skill`).send({}).expect(change === 'revoked' ? 403 : 501);
  await expect(f.sessionService.send(alpha.sessionId, { directory: alpha.directory, prompt: 'Must not run' })).rejects.toBeInstanceOf(Error);
  expect(f.prompts.length).toBe(before);
});

it('refuses isolated creation and separated main chats without host fallback', async () => {
  const isolated = await fixture({ isolated: true });
  await expect(open(isolated)).rejects.toMatchObject({ statusCode: 501, code: 'BOT_WORK_PLACEMENT_UNAVAILABLE' });
  expect(isolated.prompts).toEqual([]);
  const separated = await fixture({ separated: true });
  await expect(separated.chats.ensureMain('bot')).rejects.toMatchObject({ statusCode: 501, code: 'BOT_MAIN_UNAVAILABLE' });
  expect([...separated.records]).toEqual([]);
});

it('creates no native session when private allocation persistence fails', async () => {
  const f = await fixture();
  const { session: main } = await f.chats.ensureMain('bot');
  const admission = await f.chats.work.admit({ action: 'session.create', input: { projectId: 'alpha', prompt: 'Read.' },
    callerSessionId: main.sessionId, contextSessionId: main.sessionId });
  const file = `${digestMutationInput({ sessionId: admission.creation.allocation.sessionId })}.json`;
  await fs.mkdir(path.join(f.root, 'bots', 'work-sessions', file));
  await expect(f.sessionService.create(admission.input, admission.creation)).rejects.toBeInstanceOf(Error);
  expect([...f.records.keys()]).toEqual([main.sessionId]);
  expect(f.prompts).toEqual([]);
  expect(f.results.pending()).toEqual([]);
});

it('reopens private work authority after restart and refuses canonical directory changes', async () => {
  const f = await fixture();
  const alpha = await open(f);
  f.reopen();
  f.records.get(alpha.sessionId).metadata = {};
  const child = await f.call(alpha.sessionId, 'session.create', { prompt: 'Read a detail.', ownWork: true });
  expect(await f.chats.work.read(child.sessionId)).toMatchObject({ parentSessionId: alpha.sessionId, projectId: 'alpha' });
  f.records.get(alpha.sessionId).location.directory = f.projects.find((project) => project.id === 'beta').path;
  const before = f.prompts.length;
  await request(f.app).post(`/api/session/${alpha.sessionId}/prompt`).send({ text: 'Moved session' }).expect(403);
  expect(f.prompts.length).toBe(before);
});

it('retains private authority when a project is revoked during creation, even after display metadata is removed', async () => {
  const f = await fixture();
  await f.chats.ensureMain('bot');
  f.onCreate(async () => { await f.editBot({ projects: { beta: 'read' } }); });
  let failed;
  try { await open(f); } catch (error) { failed = error; }
  expect(failed).toMatchObject({ partial: true, sessionId: expect.any(String) });
  f.records.get(failed.sessionId).metadata = {};
  expect(await f.chats.work.read(failed.sessionId)).toMatchObject({ projectId: 'alpha' });
  await request(f.app).post(`/api/session/${failed.sessionId}/prompt`).send({ text: 'Must not run' }).expect(403);
  expect(f.prompts).toEqual([]);
});

it('keeps an auxiliary result pending while its root is revoked and delivers through the same owner after access returns', async () => {
  const f = await fixture();
  const alpha = await open(f);
  const child = await f.call(alpha.sessionId, 'session.create', { prompt: 'Read a detail.', ownWork: true });
  await f.editBot({ projects: { beta: 'read' } });
  const refused = f.waitForWakeFailure();
  const delivered = f.complete(child.sessionId, 'Auxiliary answer', alpha.sessionId);
  const outcome = await Promise.race([refused.then((error) => ({ error })), delivered.then((delivery) => ({ delivery }))]);
  expect(outcome).toMatchObject({ error: { code: 'BOT_PROJECT_ACCESS_REQUIRED' } });
  expect(f.deliveries).toEqual([]);
  expect(f.results.pending().filter((entry) => entry.sessionId === child.sessionId)).toHaveLength(1);
  await f.editBot({ projects: { alpha: 'read', beta: 'read' } });
  f.results.processPayload({ type: 'session.status', properties: { sessionID: child.sessionId, status: { type: 'idle' } } });
  expect(await delivered).toMatchObject({ sessionId: alpha.sessionId, resume: true });
});

it('lists eligible sibling work while excluding revoked projects and sessions moved outside their captured directory', async () => {
  const f = await fixture();
  const alpha = await open(f);
  const beta = await open(f, 'beta');
  await f.call(alpha.sessionId, 'session.create', { prompt: 'Read a detail.', ownWork: true });
  const { session: main } = await f.chats.ensureMain('bot');
  await f.editBot({ projects: { beta: 'read' } });
  expect((await f.call(main.sessionId, 'session.list', {})).sessions.map((session) => session.id)).toEqual([beta.sessionId]);
  f.records.get(beta.sessionId).location.directory = alpha.directory;
  expect((await f.call(main.sessionId, 'session.list', {})).sessions).toEqual([]);
});

it('excludes an unregistered project without hiding eligible sibling work', async () => {
  const f = await fixture();
  await open(f);
  const beta = await open(f, 'beta');
  const { session: main } = await f.chats.ensureMain('bot');
  f.projects.splice(f.projects.findIndex((project) => project.id === 'alpha'), 1);
  expect((await f.call(main.sessionId, 'session.list', {})).sessions.map((session) => session.id)).toEqual([beta.sessionId]);
});
