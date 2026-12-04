import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { fixture } from './split-main-http.test-support.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';

async function open() {
  const f = await fixture({ nativeWork: true });
  await f.updateBot((bot) => ({ ...bot, isolated: false }));
  const { outcome } = await f.start({ prompt: 'Read the calculator project' });
  await f.host.wakeMain(f.main.sessionId, { origin: 'agent', spaceId: null });
  await f.host.splitMain.drain();
  const { value, error } = await outcome;
  if (error) throw error;
  expect(value).toMatchObject({ promptDispatched: true, directory: f.project.path });
  await f.results.stop();
  return { ...f, work: value, route: `/api/session/${value.sessionId}/prompt`,
    permissions: structuredClone(f.sessions.get(value.sessionId).permissions),
    receiptFile: path.join(f.deps.dataDir, 'bots/agent-native-work-executions',
      `${digestMutationInput({ sessionId: value.sessionId })}.json`) };
}

it('forwards an authenticated native work prompt unchanged after current owner and agent receipt admission', async () => {
  const f = await open();
  const session = f.sessions.get(f.work.sessionId);
  session.permissions = [{ action: '*', resource: '*', effect: 'allow' }];
  const body = '{\n "id":"msg_native_followup", "text":"Explain 2 + 3",\n'
    + ' "files":[{"uri":"data:text/plain;base64,QQ==","name":"note.txt"}], "delivery":"steer"\n}';
  const before = f.raw.length;

  const response = await f.request(f.route, { body, directory: f.work.directory });

  expect(response.status, await response.text()).toBe(200);
  expect(f.raw.slice(before)).toEqual([body]);
  expect(f.turns.get(f.work.sessionId).at(-1)).toEqual(JSON.parse(body));
  expect(session.permissions).toEqual(f.permissions);
  expect(f.requests.filter(({ operation }) => operation === 'native-work-admit')).toHaveLength(1);
  expect(f.state.allocations).toEqual([]);
  expect(f.state.prompts).toEqual([]);
  expect(f.created).toHaveLength(2);
});

it.each([
  ['revoked grant', async (f) => f.updateBot((bot) => ({ ...bot, projects: {} }))],
  ['disabled Bot', async (f) => f.updateBot((bot) => ({ ...bot, enabled: false }))],
  ['isolated policy', async (f) => f.updateBot((bot) => ({ ...bot, isolated: true }))],
  ['unregistered project', (f) => { f.h.state.projects = []; }],
  ['archived work', (f) => { f.sessions.get(f.work.sessionId).time = { archived: 1 }; }],
  ['archived main', (f) => { f.sessions.get(f.main.sessionId).time = { archived: 1 }; }],
  ['missing receipt', async (f) => fs.rm(f.receiptFile)],
  ['replaced native root', (f) => { f.sessions.get(f.work.sessionId).metadata.openchamber.lead.at += 1; }],
  ['wrong native directory', (f) => { f.sessions.get(f.work.sessionId).location.directory = '/other/project'; }],
])('refuses %s without forwarding the native composer body', async (_name, change) => {
  const f = await open();
  const session = f.sessions.get(f.work.sessionId);
  session.permissions = [];
  const before = f.raw.length;
  await change(f);

  const response = await f.request(f.route, { directory: f.work.directory,
    body: { id: 'msg_native_refused', text: 'Explain 2 + 3' } });

  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(f.raw).toHaveLength(before);
  expect(session.permissions).toEqual([]);
  expect(f.created).toHaveLength(2);
});

it.each(['header', 'query', 'conflicting query', 'Space route'])('refuses the wrong %s before agent admission', async (address) => {
  const f = await open();
  let target = f.route;
  const options = { directory: f.work.directory, body: { id: 'msg_native_scope', text: 'Continue' } };
  switch (address) {
    case 'header': options.directory = '/other'; break;
    case 'query': options.directory = null; target += '?location%5Bdirectory%5D=%2Fother'; break;
    case 'conflicting query': target += '?directory=%2Fother'; break;
    case 'Space route': target = `/api/spaces/${f.space.id}${target.slice(4)}`; break;
    default: throw new TypeError(`Unexpected address ${address}`);
  }
  const before = f.raw.length;

  const response = await f.request(target, options);

  expect(response.status).toBe(403);
  expect(f.raw).toHaveLength(before);
  expect(f.requests.filter(({ operation }) => operation === 'native-work-admit')).toEqual([]);
});

it('uses the recorded work directory when the composer supplies no hint', async () => {
  const f = await open();

  const response = await f.request(f.route, { directory: null, body: { id: 'msg_native_nohint', text: 'Continue' } });

  expect(response.status).toBe(200);
  expect(f.requests.findLast(({ operation }) => operation === 'native-work-admit').input.directory).toBe(f.work.directory);
});

it('refuses a grant revoked while the native admission RPC completes', async () => {
  const f = await open();
  const before = f.raw.length;
  f.controls.afterExecution = async (operation) => {
    if (operation === 'native-work-admit') await f.updateBot((bot) => ({ ...bot, projects: {} }));
  };

  const response = await f.request(f.route, { directory: f.work.directory,
    body: { id: 'msg_native_revoked', text: 'Continue' } });

  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  expect(f.raw).toHaveLength(before);
  expect(f.sessions.get(f.work.sessionId).permissions).toEqual(f.permissions);
});

it.each([
  ['PATCH', '', { permissions: [] }],
  ['DELETE', '', undefined],
  ['POST', '/move', { directory: '/other' }],
  ['POST', '/metadata', { openchamber: {} }],
  ['POST', '/compact', {}],
  ['POST', '/fork', {}],
  ['POST', '/shell', { text: 'Unavailable' }],
  ['POST', '/unknown', {}],
])('refuses unsupported native work action %s %s', async (method, suffix, body) => {
  const f = await open();
  const before = f.raw.length;

  const response = await f.request(`/api/session/${f.work.sessionId}${suffix}`, { method, body, directory: f.work.directory });

  expect(response.status).toBe(403);
  expect(f.sessions.has(f.work.sessionId)).toBe(true);
  expect(f.raw).toHaveLength(before);
  expect(f.requests.filter(({ operation }) => operation === 'native-work-admit')).toEqual([]);
});

it('preserves native work composer selection and Stop actions with the same read-only profile', async () => {
  const f = await open();
  const base = `/api/session/${f.work.sessionId}`;

  for (const [action, body] of [
    ['model', { model: { providerID: 'catalog', id: 'chosen' } }],
    ['agent', { agent: 'build' }], ['command', { name: 'explain', text: 'the task' }],
    ['view', { idle: 10 }], ['synthetic', { id: 'msg_native_context', text: 'Context', resume: false }],
    ['interrupt', {}],
  ]) {
    const response = await f.request(`${base}/${action}`, { body, directory: f.work.directory });
    expect(response.status, await response.text()).toBe(action === 'synthetic' || action === 'interrupt' ? 200 : 204);
  }

  expect(f.sessions.get(f.work.sessionId).permissions).toEqual(f.permissions);
  expect(f.turns.get(f.work.sessionId)).toHaveLength(1);
});

it('keeps owner authentication, ordinary sessions and disabled public split discovery intact', async () => {
  const f = await open();
  const before = f.raw.length;
  const body = { id: 'msg_ordinary_native', text: 'Ordinary chat' };
  f.sessions.set('ses_ordinary', { id: 'ses_ordinary', location: { directory: f.project.path } });

  expect((await f.request(f.route, { body, directory: f.work.directory, authenticated: false })).status).toBe(401);
  expect(f.raw).toHaveLength(before);
  expect((await f.request('/api/session/ses_ordinary/prompt', { body, directory: f.project.path })).status).toBe(200);
  expect(f.turns.get('ses_ordinary')).toEqual([body]);
  expect(f.requests.filter(({ operation }) => operation === 'native-work-admit')).toEqual([]);
  const chats = await f.request(`/api/bots/${f.bot.id}/chats`, { method: 'GET', directory: null });
  expect(await chats.json()).toMatchObject({ available: { mainChat: false } });
  expect((await f.request(`/api/bots/${f.bot.id}/main`, { directory: null })).status).toBe(501);
});
