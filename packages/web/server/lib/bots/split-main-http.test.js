import { expect, it } from 'vitest';
import { fixture } from './split-main-http.test-support.js';
import { describeBotPurpose, KNOWLEDGE_ENTRY_KEYS } from '../session-knowledge/runtime.js';

const route = (f, suffix) => `/api/session/${f.main.sessionId}${suffix}`;

it.each(['Renamed conversation', '', '  Keep whitespace  '])('renames and rereads only the native title %j', async (title) => {
  const f = await fixture({ mainTitles: true });
  await f.request(route(f, '/prompt'), { body: { id: 'msg_title00001', text: 'Retain this transcript' } });
  const before = structuredClone(f.sessions.get(f.main.sessionId));
  f.controls.knowledge = false;

  const response = await f.request(route(f, ''), { method: 'PATCH', body: { title } });

  expect(response.status).toBe(204);
  const reread = await f.request(route(f, ''), { method: 'GET' });
  expect(await reread.json()).toEqual({ data: { ...before, title } });
  expect(f.turns.get(f.main.sessionId)).toEqual([{ id: 'msg_title00001', text: 'Retain this transcript' }]);
  expect(f.created).toHaveLength(1);
  expect(f.titleWrites).toEqual([{ sessionId: f.main.sessionId, body: { title }, directory: f.main.directory }]);
});

it('uses the ordinary authenticated composer route without consuming or rewriting its body', async () => {
  const f = await fixture();
  const body = '{\n  "id": "msg_direct0001", "text": "Explain the synthetic task",\n'
    + '  "files": [{"uri":"data:text/plain;base64,QQ==","name":"note.txt"}], "delivery":"steer"\n}';

  const response = await f.request(route(f, '/prompt'), { body });

  expect(response.status).toBe(200);
  expect(f.turns.get(f.main.sessionId)).toEqual([JSON.parse(body)]);
  expect(f.raw).toEqual([body]);
  expect(f.h.records.size).toBe(0);
  expect(f.results.pending()).toEqual([]);
  expect(f.instructions.get(KNOWLEDGE_ENTRY_KEYS.botPurpose)).toBe(describeBotPurpose(f.bot));
});

it('refreshes name and mission on the same acknowledged main before an ordinary prompt sync', async () => {
  const f = await fixture();
  const purpose = { name: 'Catalog guide', mission: 'Explain the controlled catalog labels.' };
  await f.updateBot((bot) => ({ ...bot, ...purpose }));

  const response = await f.request(route(f, '/prompt'), { body: { id: 'msg_purpose001', text: 'Explain the catalog.' } });

  expect(response.status).toBe(200);
  expect(f.turns.get(f.main.sessionId)).toHaveLength(1);
  expect(f.instructions.get(KNOWLEDGE_ENTRY_KEYS.botPurpose)).toBe(describeBotPurpose(purpose));
  expect(f.created.map(({ id }) => id)).toEqual([f.main.sessionId]);
});

it('preserves native model, agent, command, view and Stop behavior for the verified main', async () => {
  const f = await fixture();
  const model = { providerID: 'catalog', id: 'chosen', variant: 'high' };
  expect((await f.request(route(f, '/model'), { body: { model } })).status).toBe(204);
  expect((await f.request(route(f, '/agent'), { body: { agent: 'build' } })).status).toBe(204);
  expect((await f.request(route(f, '/command'), { body: { name: 'explain', text: 'the task' } })).status).toBe(204);
  expect((await f.request(route(f, '/view'), { body: { idle: 10 } })).status).toBe(204);
  expect((await f.request(route(f, '/prompt'), { body: { id: 'msg_direct0002', text: 'Continue' } })).status).toBe(200);

  const stopped = await f.request(route(f, '/interrupt'));

  expect(await stopped.json()).toEqual({ interrupted: true });
  expect(f.sessions.get(f.main.sessionId)).toMatchObject({
    model, agent: 'build', command: { name: 'explain', text: 'the task' }, view: { idle: 10 }, running: false,
  });
});

it('keeps Stop available when current purpose knowledge cannot be written', async () => {
  const f = await fixture();
  expect((await f.request(route(f, '/prompt'), { body: { id: 'msg_running001', text: 'Continue' } })).status).toBe(200);
  f.controls.knowledge = false;

  const stopped = await f.request(route(f, '/interrupt'));

  expect(stopped.status).toBe(200);
  expect(await stopped.json()).toEqual({ interrupted: true });
  expect(f.sessions.get(f.main.sessionId).running).toBe(false);
});

it('passes ordinary synthetic context through the native route without using the result receiver', async () => {
  const f = await fixture();
  const body = { id: 'msg_context0001', text: 'User-provided context', resume: false, metadata: { source: 'user-context' } };

  const response = await f.request(route(f, '/synthetic'), { body });

  expect(response.status).toBe(200);
  expect([...f.synthetic.values()]).toEqual([body]);
  expect(f.requests.filter(({ operation }) => operation === 'main-result-deliver')).toEqual([]);
});

it.each(['grant revoked', 'disabled', 'unregistered', 'archived', 'wrong root', 'wrong native directory', 'changed reply address', 'native read unavailable']
  .flatMap((change) => ['prompt', 'title'].map((operation) => [change, operation])))(
  'refuses native writes when %s during %s',
  async (change, operation) => {
    const f = await fixture({ mainTitles: true });
    f.instructions.clear();
    switch (change) {
      case 'grant revoked': await f.updateBot((bot) => ({ ...bot, projects: {} })); break;
      case 'disabled': await f.updateBot((bot) => ({ ...bot, enabled: false })); break;
      case 'unregistered': f.h.state.projects = []; break;
      case 'archived': f.sessions.get(f.main.sessionId).time = { archived: 10 }; break;
      case 'wrong root': f.sessions.get(f.main.sessionId).parentID = 'ses_other'; break;
      case 'wrong native directory': f.sessions.get(f.main.sessionId).location.directory = '/other/root'; break;
      case 'native read unavailable': f.controls.readStatus = 503; break;
      case 'changed reply address': {
        const reply = f.controls.reply;
        f.controls.reply = async (operation, input) => {
          const result = await reply(operation, input);
          return operation === 'main-read' ? { ...result, session: { ...result.session, directory: '/other/root' } } : result;
        };
        break;
      }
      default: throw new Error(`Unexpected fixture change ${change}`);
    }

    const response = await f.request(route(f, operation === 'title' ? '' : '/prompt'), operation === 'title'
      ? { method: 'PATCH', body: { title: 'Denied title' } } : { body: { id: 'msg_denied0001', text: 'Continue' } });

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(f.turns.size).toBe(0);
    expect(f.h.records.size).toBe(0);
    expect(f.created).toHaveLength(1);
    expect(f.instructions.has(KNOWLEDGE_ENTRY_KEYS.botPurpose)).toBe(false);
    expect(f.titleWrites).toEqual([]);
  },
);

it.each(['prompt', 'title'])('rechecks the current grant after the authenticated native main probe returns for %s', async (operation) => {
  const f = await fixture({ mainTitles: true });
  f.controls.afterExecution = async (operation) => {
    if (operation === 'main-read') await f.updateBot((bot) => ({ ...bot, projects: {} }));
  };

  const response = await f.request(route(f, operation === 'title' ? '' : '/prompt'), operation === 'title'
    ? { method: 'PATCH', body: { title: 'Denied title' } } : { body: { id: 'msg_changed0001', text: 'Continue' } });

  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  expect(f.turns.size).toBe(0);
  expect(f.titleWrites).toEqual([]);
});

it.each(['header', 'query', 'conflicting query', 'Space route'].flatMap((address) =>
  ['prompt', 'title'].map((operation) => [address, operation])))('refuses a known main addressed through the wrong %s for %s', async (address, operation) => {
  const f = await fixture({ mainTitles: true });
  let target = route(f, operation === 'title' ? '' : '/prompt');
  const options = operation === 'title' ? { method: 'PATCH', body: { title: 'Denied title' } }
    : { body: { id: 'msg_scope0001', text: 'Continue' } };
  switch (address) {
    case 'header': options.directory = f.project.path; break;
    case 'query': target += '?location%5Bdirectory%5D=%2Fother'; options.directory = null; break;
    case 'conflicting query': target += '?location%5Bdirectory%5D=%2Fother'; break;
    case 'Space route': target = `/api/spaces/${f.space.id}${target.slice(4)}`; break;
    default: throw new Error(`Unexpected fixture address ${address}`);
  }

  const response = await f.request(target, options);

  expect(response.status).toBe(403);
  expect(f.turns.size).toBe(0);
  expect(f.titleWrites).toEqual([]);
});

it.each([null, 42, true, {}])('retains invalid native title refusal for %j', async (title) => {
  const f = await fixture({ mainTitles: true });
  const response = await f.request(route(f, ''), { method: 'PATCH', body: { title } });
  expect(response.status).toBe(400);
  expect(f.titleWrites).toEqual([]);
});

it('rechecks title authority under the owner lock after initial HTTP admission', async () => {
  const f = await fixture({ mainTitles: true });
  let probes = 0;
  f.controls.afterExecution = async (operation) => {
    if (operation === 'main-read' && ++probes === 2) await f.updateBot((bot) => ({ ...bot, projects: {} }));
  };
  const response = await f.request(route(f, ''), { method: 'PATCH', body: { title: 'Denied title' } });
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  expect(f.titleWrites).toEqual([]);
});

it('refuses a title operation whose exact current session or captured directory differs', async () => {
  const f = await fixture({ mainTitles: true });
  expect(await f.host.splitMain.renameMainSession('ses_other', { directory: f.main.directory, title: 'Denied' })).toBe(null);
  await expect(f.host.splitMain.renameMainSession(f.main.sessionId, { directory: f.project.path, title: 'Denied' }))
    .rejects.toMatchObject({ code: 'BOT_MAIN_SCOPE_MISMATCH' });
  expect(f.titleWrites).toEqual([]);
});

it('leaves an ordinary title update body to native handling despite copied Bot metadata', async () => {
  const f = await fixture({ mainTitles: true });
  const id = 'ses_ordinary';
  f.sessions.set(id, { id, location: { directory: f.project.path }, metadata: structuredClone(f.sessions.get(f.main.sessionId).metadata) });
  const body = { title: 'Ordinary title', metadata: { ordinary: true } };
  const response = await f.request(`/api/session/${id}`, { method: 'PATCH', body, directory: f.project.path });
  expect(response.status).toBe(204);
  expect(f.titleWrites).toEqual([{ sessionId: id, body, directory: f.project.path }]);
});

it.each([
  ['PATCH', '', { title: 'Rename', permissions: [] }],
  ['PATCH', '', { title: 'Rename', metadata: {} }],
  ['PATCH', '', { title: 'Rename', time: { archived: 10 } }],
  ['PATCH', '', { permissions: [] }],
  ['PATCH', '', {}],
  ['DELETE', '', undefined],
  ['POST', '/move', { directory: '/other' }],
  ['POST', '/shell', { text: 'not admitted' }],
  ['POST', '/compact', {}],
  ['POST', '/metadata', { openchamber: { automation: null } }],
  ['POST', '/fork', {}],
])('refuses unmounted native main control %s %s', async (method, suffix, body) => {
  const f = await fixture({ mainTitles: true });

  const response = await f.request(route(f, suffix), { method, body });

  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ code: 'BOT_MAIN_CONTROL_UNAVAILABLE' });
  expect(f.sessions.has(f.main.sessionId)).toBe(true);
  expect(f.turns.size).toBe(0);
  expect(f.titleWrites).toEqual([]);
});

it('keeps owner authentication and ordinary sessions while opening the split main through its public route', async () => {
  const f = await fixture();
  const body = { id: 'msg_normal0001', text: 'Ordinary chat' };
  const ordinary = 'ses_ordinary';
  f.sessions.set(ordinary, { id: ordinary, location: { directory: f.project.path },
    metadata: structuredClone(f.sessions.get(f.main.sessionId).metadata) });

  expect((await f.request(route(f, '/prompt'), { body, authenticated: false })).status).toBe(401);
  expect((await f.request(`/api/session/${ordinary}/prompt`, { body, directory: f.project.path })).status).toBe(200);
  expect(f.turns.get(ordinary)).toEqual([body]);
  expect(f.instructions.has(KNOWLEDGE_ENTRY_KEYS.botPurpose)).toBe(false);
  const chats = await f.request(`/api/bots/${f.bot.id}/chats`, { method: 'GET', directory: null });
  expect(chats.status).toBe(200);
  expect(await chats.json()).toMatchObject({ main: f.main, available: { mainChat: true, takeOver: false } });
  const main = await f.request(`/api/bots/${f.bot.id}/main`, { directory: null });
  expect(main.status).toBe(200);
  expect(await main.json()).toEqual({ session: f.main });
  expect((await f.request(route(f, '/prompt'), { body })).status).toBe(200);
  expect(f.turns.get(f.main.sessionId)).toEqual([body]);
});
