import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createAgentBotNativeWork } from './bot-service-native-work.js';
import { checkedBotServiceReply } from './bot-service-codec.js';
import { BOT_SERVICE_ROUTE } from './bot-service-contract.js';
import { nativeWorkFixture } from './bot-service-native-work.test-support.js';
import { createWorkFixture } from '../bots/work-sessions.test-support.js';
import { cleanups } from './bot-service-main.test-support.js';

it('creates one admitted native root with the local host permissions and stable plain first prompt', async () => {
  const local = await createWorkFixture(); cleanups.push(() => local.close());
  const { session: main } = await local.chats.ensureMain('bot');
  const localWork = await local.call(main.sessionId, 'session.create', { projectId: 'alpha', prompt: 'Read it.' });
  const f = await nativeWorkFixture();

  const [created, repeated] = await Promise.all([f.work.create(f.input), f.work.create(f.input)]);

  expect(repeated).toEqual(created);
  expect(created).toMatchObject({ sessionId: f.input.owner.sessionId, projectId: f.project.id,
    directory: f.project.path, promptDispatched: true, dispatchedAsCommand: false,
    selection: { providerID: 'test', modelID: 'model', agent: 'build' } });
  expect(f.workCreated()).toHaveLength(1);
  expect(f.workCreated()[0]).toMatchObject({ id: created.sessionId, location: { directory: f.project.path },
    metadata: { openchamber: { lead: { at: expect.any(Number) },
      automation: { source: 'bot', role: 'work', botId: f.bot.id, projectId: f.project.id, mainSessionId: f.input.request.sessionId } } } });
  expect(f.workCreated()[0].parentID).toBeUndefined();
  expect(f.workCreated()[0].metadata.openchamber.kind).toBeUndefined();
  expect(f.state.prompts).toEqual([expect.objectContaining({
    sessionId: created.sessionId, id: 'msg_nativework1234', text: '/read the project', directory: f.project.path,
    permissions: local.records.get(localWork.sessionId).permissions,
  })]);
  expect([...new Set(f.state.reads.map(({ directory }) => directory))]).toEqual([f.project.path]);
  expect([...new Set(f.state.reads.map(({ path }) => path))].sort()).toEqual(['/api/agent', '/api/model']);
  await f.restart();
  expect((await f.send('native-work-create', f.input)).body.result).toEqual(created);
  expect(f.workCreated()).toHaveLength(1);
  expect(f.state.prompts).toHaveLength(1);
});

it('keeps native work creation behind regular agent authentication', async () => {
  const f = await nativeWorkFixture();

  const response = await fetch(`${f.server.origin}${BOT_SERVICE_ROUTE}/native-work-create`, {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(f.input),
  });

  expect(response.status).toBe(401);
  expect(f.workCreated()).toEqual([]);
});

it.each([
  ['isolated policy', (f) => { f.state.bot.isolated = true; }, 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['disabled Bot', (f) => { f.state.bot.enabled = false; }, 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['revoked work grant', (f) => { delete f.state.bot.projects.work; }, 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['revoked setup grant', (f) => { delete f.state.bot.projects.selected; }, 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['changed main', (f) => { f.state.main = { ...f.request, capture: { ...f.request.capture, title: 'Changed' } }; }, 'BOT_WORK_SCOPE_MISMATCH'],
  ['other owned work', (f) => { f.state.work.sessionId = 'ses_otherwork1234'; }, 'BOT_WORK_SCOPE_MISMATCH'],
  ['auxiliary', (f) => { f.state.work.role = 'auxiliary'; }, 'BOT_WORK_SCOPE_MISMATCH'],
  ['known Space', (f) => { f.state.spaces.add(f.input.owner.sessionId); }, 'BOT_WORK_SCOPE_MISMATCH'],
  ['captured Space', (f) => { f.state.work.space = { spaceId: 'abcdef123456', rootSessionId: f.input.owner.sessionId, hostDirectory: f.project.path }; }, 'BOT_WORK_SCOPE_MISMATCH'],
  ['Space address', (f) => { f.state.work.directory = '/spaces/abcdef123456/work'; }, 'BOT_WORK_SCOPE_MISMATCH'],
])('refuses %s at owner admission before RPC', async (_name, configure, code) => {
  const f = await nativeWorkFixture(); configure(f);
  const before = f.requests.length;

  await expect(f.work.create(f.input)).rejects.toMatchObject({ code });

  expect(f.requests).toHaveLength(before);
  expect(f.workCreated()).toEqual([]);
});

it.each([
  ['unowned main', (_fixture, input) => { input.request.main.capture.title = 'Unrecorded'; }, 'BOT_MAIN_CAPTURE_MISMATCH', 409],
  ['archived main', (f) => { f.sessions.get(f.input.request.sessionId).time = { archived: 1 }; }, 'BOT_MAIN_SESSION_ARCHIVED', 409],
  ['missing main', (f) => { f.sessions.delete(f.input.request.sessionId); }, 'BOT_EXECUTION_FAILED', 502],
  ['unregistered work', (f) => { f.settings.projects = [f.settings.projects[0]]; }, 'agent_project_unregistered', 403],
  ['duplicate registration', (f) => { f.settings.projects.push(f.project); }, 'agent_project_unregistered', 403],
  ['unproven matching work', (f) => { f.sessions.set(f.input.owner.sessionId, { id: f.input.owner.sessionId,
    location: { directory: f.project.path }, metadata: { openchamber: { lead: { at: 1 },
      automation: { source: 'bot', role: 'work', botId: f.bot.id, projectId: f.project.id, mainSessionId: f.input.request.sessionId } } } }); }, 'BOT_WORK_SCOPE_MISMATCH', 409],
])('refuses %s on the agent before allocation', async (_name, configure, code, status) => {
  const f = await nativeWorkFixture(); const input = structuredClone(f.input); configure(f, input);

  expect(await f.send('native-work-create', input)).toMatchObject({ status, body: { code } });

  expect(f.workCreated()).toEqual([]);
  expect(f.state.prompts).toEqual([]);
});

it.each([
  { directory: '/chosen' }, { permissions: [] }, { metadata: {} }, { grants: [] }, { action: 'shell' },
])('rejects authority-bearing work input %j', async (extra) => {
  const f = await nativeWorkFixture();

  expect(await f.send('native-work-create', { ...f.input, ...extra })).toMatchObject({ status: 400 });

  expect(f.workCreated()).toEqual([]);
});

it.each([
  ['oversized prompt', (input) => { input.request.parameters.prompt = 'x'.repeat(100_001); }],
  ['other Bot', (input) => { input.owner.botId = 'other'; }],
  ['main as work', (input) => { input.owner.sessionId = input.request.sessionId; }],
  ['raw parameter path', (input) => { input.request.parameters.directory = '/chosen'; }],
  ['arbitrary action', (input) => { input.request.parameters.action = 'session.send'; }],
])('rejects %s in the request schema', async (_name, configure) => {
  const f = await nativeWorkFixture(); const input = structuredClone(f.input); configure(input);

  expect(await f.send('native-work-create', input)).toMatchObject({ status: 400 });
  expect(f.workCreated()).toEqual([]);
});

it.each(['create response', 'prompt response', 'knowledge', 'registration during selection'])(
  'retains an uncertain %s without another create or prompt after restart', async (failure) => {
    const f = await nativeWorkFixture(); const registered = [...f.settings.projects];
    if (failure === 'create response') f.controls.dropCreate = true;
    if (failure === 'prompt response') f.state.dropPrompt = true;
    if (failure === 'knowledge') f.controls.knowledge = false;
    if (failure === 'registration during selection') f.state.afterModel = () => { f.settings.projects = []; };

    expect(await f.send('native-work-create', f.input)).toMatchObject({
      status: 409, body: { code: 'BOT_WORK_CREATE_OUTCOME_UNKNOWN', state: 'outcome-unknown' },
    });
    f.controls.dropCreate = false; f.state.dropPrompt = false; f.controls.knowledge = true;
    f.settings.projects = registered;
    f.state.afterModel = null;
    await f.restart();
    expect(await f.send('native-work-create', f.input)).toMatchObject({
      status: 409, body: { code: 'BOT_WORK_CREATE_OUTCOME_UNKNOWN', state: 'outcome-unknown' },
    });
    expect(f.workCreated()).toHaveLength(1);
    expect(f.state.prompts).toHaveLength(failure === 'prompt response' ? 1 : 0);
  });

it('retains missing prompt acknowledgement as undispatched without retrying', async () => {
  const f = await nativeWorkFixture(); f.state.acknowledge = false;

  const result = await f.work.create(f.input);
  expect(result).toMatchObject({ promptDispatched: false, promptError: expect.any(String) });
  f.state.acknowledge = true;
  expect(await f.work.create(f.input)).toEqual(result);
  expect(f.state.prompts).toHaveLength(1);
});

it('preserves native read failure as failure before allocating', async () => {
  const f = await nativeWorkFixture();
  f.controls.beforeRead = (req) => { if (req.params.id === f.input.owner.sessionId) f.controls.readStatus = 503; };

  expect(await f.send('native-work-create', f.input)).toMatchObject({ status: 502, body: { code: 'BOT_EXECUTION_FAILED' } });
  expect(f.workCreated()).toEqual([]);
  f.controls.beforeRead = null; f.controls.readStatus = null;
  expect(await f.work.create(f.input)).toMatchObject({ promptDispatched: true });
  expect(f.workCreated()).toHaveLength(1);
});

it.each([
  ['native parent', (info) => { info.parentID = 'ses_foreignparent'; }],
  ['operator link', (info) => { info.metadata.openchamber.kind = 'operator-child'; }],
  ['directory', (info) => { info.location.directory = '/different'; }],
  ['main capture', (info) => { info.metadata.openchamber.automation.mainSessionId = 'ses_othermain1234'; }],
  ['archive', (info) => { info.time = { archived: 1 }; }],
])('refuses a changed %s before the first prompt', async (_name, change) => {
  const f = await nativeWorkFixture();
  f.state.afterModel = () => change(f.sessions.get(f.input.owner.sessionId));

  expect(await f.send('native-work-create', f.input)).toMatchObject({
    status: 409, body: { code: 'BOT_WORK_CREATE_OUTCOME_UNKNOWN', state: 'outcome-unknown' },
  });

  expect(f.workCreated()).toHaveLength(1);
  expect(f.state.prompts).toEqual([]);
});

it('refuses changed receipts, reused calls and reused native identities', async () => {
  const f = await nativeWorkFixture(); await f.work.create(f.input);
  const changed = structuredClone(f.input); changed.request.parameters.prompt = 'Another prompt';
  const anotherWork = structuredClone(f.input); anotherWork.owner.sessionId = 'ses_otherwork1234';
  const anotherCall = structuredClone(f.input); anotherCall.request.callId = 'another-call';
  const moved = path.join(f.root, 'moved-work'); await fs.mkdir(moved);

  for (const input of [changed, anotherWork, anotherCall]) {
    expect(await f.send('native-work-create', input)).toMatchObject({ status: 409, body: { code: 'BOT_WORK_SCOPE_MISMATCH' } });
  }
  f.project.path = moved;
  expect(await f.send('native-work-create', f.input)).toMatchObject({ status: 409, body: { code: 'BOT_WORK_SCOPE_MISMATCH' } });
  expect(f.workCreated()).toHaveLength(1);
  expect(f.state.prompts).toHaveLength(1);
});

it('requires explicit owner admission and rejects unrelated native replies', async () => {
  const f = await nativeWorkFixture();
  expect(() => createAgentBotNativeWork(f.upstream, {})).toThrow('current owner');
  const result = await f.work.create(f.input);

  expect(() => checkedBotServiceReply('native-work-create', f.wireFor(f.input), { ...result, sessionId: 'ses_unrelated1234' }))
    .toThrow('BOT_EXECUTION_UNRELATED_REPLY');
  f.controls.reply = () => ({ ...result, directory: '/spaces/abcdef123456/work' });
  await expect(f.work.create(f.input)).rejects.toMatchObject({ code: 'BOT_EXECUTION_UNRELATED_REPLY' });
});

it('refuses a stale agent registration before native creation', async () => {
  const f = await nativeWorkFixture();
  const admitted = path.join(f.root, 'owner-project'); await fs.mkdir(admitted);
  f.state.project = { ...f.project, path: admitted };
  f.state.work.directory = admitted;

  await expect(f.work.create(f.input)).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH', status: 409 });

  expect(f.workCreated()).toEqual([]);
  expect(f.state.prompts).toEqual([]);
});

it('executes a matching symlink registration in its canonical directory', async () => {
  const f = await nativeWorkFixture();
  const canonical = f.project.path;
  const alias = path.join(f.root, 'work-link'); await fs.symlink(canonical, alias);
  f.project.path = alias; f.state.work.directory = alias;

  const result = await f.work.create(f.input);

  expect(result.directory).toBe(canonical);
  expect(result.promptDispatched).toBe(true);
  expect(f.state.prompts).toEqual([expect.objectContaining({ directory: canonical })]);
});
