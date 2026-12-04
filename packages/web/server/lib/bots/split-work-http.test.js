import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { fixture } from './split-main-http.test-support.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';

async function open(access = 'read') {
  const f = await fixture({ spaces: true, nativeCheckout: access === 'pr' });
  await f.updateBot((bot) => ({ ...bot, projects: { [f.project.id]: access } }));
  const { outcome } = await f.start({ prompt: 'Explain the calculator addition function' });
  await f.host.wakeMain(f.main.sessionId, { origin: 'agent', spaceId: null });
  await f.host.splitMain.drain();
  const { value, error } = await outcome;
  expect(error).toBeUndefined();
  expect(value).toMatchObject({ promptDispatched: true, directory: f.space.directory });
  await f.results.stop();
  return { ...f, work: value,
    route: `/api/session/${value.sessionId}/prompt`,
    placementFile: path.join(f.dataDir, 'bots/work-space-placement',
      `${digestMutationInput({ rootSessionId: value.sessionId })}.json`) };
}

it.each(['read', 'pr'])('forwards a normal %s work follow-up unchanged to its captured Space with a refreshed native profile', async (access) => {
  const f = await open(access);
  const before = await fs.readFile(f.placementFile, 'utf8');
  f.state.sessions.get(f.work.sessionId).permissions = [{ action: '*', resource: '*', effect: 'allow' }];
  const body = '{\n "id":"msg_calculator_followup", "text":"Explain how 2 + 3 is calculated",\n'
    + ' "files":[{"uri":"data:text/plain;base64,QQ==","name":"note.txt"}], "delivery":"steer"\n}';

  const response = await f.request(f.route, { body, directory: f.work.directory });

  expect(response.status, await response.text()).toBe(200);
  expect(f.spaceRaw).toEqual([body]);
  expect(f.state.prompts).toHaveLength(2);
  expect(f.state.prompts[1]).toMatchObject({ sessionId: f.work.sessionId, ...JSON.parse(body) });
  expect(f.state.prompts[1].record.permissions).toContainEqual({ action: '*', resource: '*', effect: 'deny' });
  expect(f.state.prompts[1].record.permissions).not.toContainEqual({ action: 'openchamber_bot', resource: '*', effect: 'allow' });
  expect(f.state.prompts[1].record.permissions.some((rule) => rule.action === 'edit' && rule.effect === 'allow')).toBe(access === 'pr');
  expect(await fs.readFile(f.placementFile, 'utf8')).toBe(before);
  expect(f.state.allocations).toHaveLength(1);
  expect(f.turns.size).toBe(0);
});

it.each([
  'wrong Space', 'missing address', 'wrong directory', 'conflicting directory', 'missing placement',
  'changed placement', 'archived', 'revoked project', 'revoked model', 'disabled', 'unregistered',
  'changed registry', 'changed policy', 'archived main', 'replaced main', 'revoked Space grant',
  'wrong native root', 'missing main capture', 'non-Space work',
])('refuses a direct Space follow-up with %s before native forwarding', async (change) => {
  const f = await open();
  let route = f.route;
  const input = { body: { id: 'msg_refused_followup', text: 'Explain 2 + 3' }, directory: f.work.directory };
  switch (change) {
    case 'wrong Space': route = `/api/spaces/123456abcdef${route.slice(4)}`; input.directory = null; break;
    case 'missing address': input.directory = null; break;
    case 'wrong directory': input.directory = `${f.work.directory}/other`; break;
    case 'conflicting directory': route += '?location%5Bdirectory%5D=%2Fother'; break;
    case 'missing placement': await fs.rm(f.placementFile); break;
    case 'changed placement': {
      const saved = JSON.parse(await fs.readFile(f.placementFile, 'utf8'));
      await fs.writeFile(f.placementFile, JSON.stringify({ ...saved, capture: {
        spaceId: '123456abcdef', directory: '/spaces/123456abcdef/project',
      } }));
      break;
    }
    case 'missing main capture': {
      const saved = JSON.parse(await fs.readFile(f.placementFile, 'utf8'));
      delete saved.main;
      await fs.writeFile(f.placementFile, JSON.stringify(saved));
      break;
    }
    case 'non-Space work': {
      const file = path.join(f.dataDir, 'bots/work-sessions',
        `${digestMutationInput({ sessionId: f.work.sessionId })}.json`);
      const saved = JSON.parse(await fs.readFile(file, 'utf8'));
      delete saved.space;
      await fs.writeFile(file, JSON.stringify({ ...saved, directory: f.project.path,
        agent: { projectDirectory: f.project.path } }));
      input.directory = f.project.path;
      break;
    }
    case 'archived': f.state.sessions.get(f.work.sessionId).time.archived = 1; break;
    case 'wrong native root': f.state.sessions.get(f.work.sessionId).parentID = 'ses_unrelated'; break;
    case 'revoked Space grant': f.space.grants = []; break;
    case 'revoked project': await f.updateBot((bot) => ({ ...bot, projects: {} })); break;
    case 'revoked model': await f.updateBot((bot) => ({ ...bot, space: { ...bot.space, grants: [] } })); break;
    case 'disabled': await f.updateBot((bot) => ({ ...bot, enabled: false })); break;
    case 'unregistered': f.h.state.projects = []; break;
    case 'changed registry': f.h.state.projects = [{ ...f.project, path: '/different/project' }]; break;
    case 'changed policy': await f.updateBot((bot) => ({ ...bot, isolated: false })); break;
    case 'archived main': f.sessions.get(f.main.sessionId).time = { archived: 1 }; break;
    case 'replaced main': {
      f.sessions.get(f.main.sessionId).time = { archived: 1 };
      await f.host.splitMain.ensure(f.bot.id);
      await f.host.splitMain.drain();
      break;
    }
    default: throw new Error(`Unexpected admission case ${change}`);
  }

  const response = await f.request(route, input);

  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(f.spaceRaw).toEqual([]);
  expect(f.state.prompts).toHaveLength(1);
  expect(f.turns.size).toBe(0);
  expect(f.state.allocations).toHaveLength(1);
});

it('rechecks revoked project access after the captured native root read', async () => {
  const f = await open();
  f.state.afterRequest = async (route) => {
    if (route === `GET /api/session/${f.work.sessionId}`) await f.updateBot((bot) => ({ ...bot, projects: {} }));
  };

  const response = await f.request(f.route, {
    directory: f.work.directory, body: { id: 'msg_revoked_followup', text: 'Explain 2 + 3' },
  });

  const result = await response.json();
  expect(response.status, JSON.stringify(result)).toBe(409);
  expect(result).toEqual({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  expect(f.spaceRaw).toEqual([]);
  expect(f.state.prompts).toHaveLength(1);
});

it('keeps native Space follow-ups authenticated and public split discovery closed', async () => {
  const f = await open();
  const response = await f.request(f.route, { authenticated: false,
    directory: f.work.directory, body: { id: 'msg_unauthenticated', text: 'Explain 2 + 3' } });
  expect(response.status).toBe(401);
  expect(f.state.prompts).toHaveLength(1);
  const chats = await f.request(`/api/bots/${f.bot.id}/chats`, { method: 'GET', directory: null });
  expect(await chats.json()).toMatchObject({ available: { mainChat: false } });
  const main = await f.request(`/api/bots/${f.bot.id}/main`, { directory: null });
  expect(main.status).toBe(501);
});
