import { expect, it } from 'vitest';
import { fixture } from './split-main-http.test-support.js';

const route = (f, suffix) => `/api/session/${f.main.sessionId}${suffix}`;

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

  expect(await stopped.json()).toEqual({ data: { interrupted: true } });
  expect(f.sessions.get(f.main.sessionId)).toMatchObject({
    model, agent: 'build', command: { name: 'explain', text: 'the task' }, view: { idle: 10 }, running: false,
  });
});

it('passes ordinary synthetic context through the native route without using the result receiver', async () => {
  const f = await fixture();
  const body = { id: 'msg_context0001', text: 'User-provided context', resume: false, metadata: { source: 'user-context' } };

  const response = await f.request(route(f, '/synthetic'), { body });

  expect(response.status).toBe(200);
  expect([...f.synthetic.values()]).toEqual([body]);
  expect(f.requests.filter(({ operation }) => operation === 'main-result-deliver')).toEqual([]);
});

it.each(['grant revoked', 'disabled', 'unregistered', 'archived', 'wrong root', 'wrong native directory', 'changed reply address', 'native read unavailable'])(
  'refuses the native prompt before forwarding when %s',
  async (change) => {
    const f = await fixture();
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

    const response = await f.request(route(f, '/prompt'), { body: { id: 'msg_denied0001', text: 'Continue' } });

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(f.turns.size).toBe(0);
    expect(f.h.records.size).toBe(0);
    expect(f.created).toHaveLength(1);
  },
);

it('rechecks the current grant after the authenticated native main probe returns', async () => {
  const f = await fixture();
  f.controls.afterExecution = async (operation) => {
    if (operation === 'main-read') await f.updateBot((bot) => ({ ...bot, projects: {} }));
  };

  const response = await f.request(route(f, '/prompt'), { body: { id: 'msg_changed0001', text: 'Continue' } });

  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  expect(f.turns.size).toBe(0);
});

it.each(['header', 'query', 'conflicting query', 'Space route'])('refuses a known main addressed through the wrong %s', async (address) => {
  const f = await fixture();
  let target = route(f, '/prompt');
  const options = { body: { id: 'msg_scope0001', text: 'Continue' } };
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
});

it.each([
  ['PATCH', '', { title: 'Rename', permissions: [] }],
  ['DELETE', '', undefined],
  ['POST', '/move', { directory: '/other' }],
  ['POST', '/shell', { text: 'not admitted' }],
  ['POST', '/compact', {}],
  ['POST', '/metadata', { openchamber: { automation: null } }],
  ['POST', '/fork', {}],
])('refuses unmounted native main control %s %s', async (method, suffix, body) => {
  const f = await fixture();

  const response = await f.request(route(f, suffix), { method, body });

  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ code: 'BOT_MAIN_CONTROL_UNAVAILABLE' });
  expect(f.sessions.has(f.main.sessionId)).toBe(true);
  expect(f.turns.size).toBe(0);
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
  const chats = await f.request(`/api/bots/${f.bot.id}/chats`, { method: 'GET', directory: null });
  expect(chats.status).toBe(200);
  expect(await chats.json()).toMatchObject({ main: f.main, available: { mainChat: true, takeOver: false } });
  const main = await f.request(`/api/bots/${f.bot.id}/main`, { directory: null });
  expect(main.status).toBe(200);
  expect(await main.json()).toEqual({ session: f.main });
  expect((await f.request(route(f, '/prompt'), { body })).status).toBe(200);
  expect(f.turns.get(f.main.sessionId)).toEqual([body]);
});
