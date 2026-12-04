import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { fixture } from './split-main-http.test-support.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { KNOWLEDGE_ENTRY_KEYS } from '../session-knowledge/runtime.js';

const routes = (f) => ({
  chats: () => f.request(`/api/bots/${f.bot.id}/chats`, { method: 'GET', directory: null }),
  main: () => f.request(`/api/bots/${f.bot.id}/main`, { directory: null }),
});

it('creates and reopens the exact private agent main through authenticated public routes', async () => {
  const f = await fixture();
  await fs.rm(path.join(f.dataDir, 'bots/main-sessions'), { recursive: true });
  const api = routes(f);
  const before = f.created.length;
  expect(await (await api.chats()).json()).toMatchObject({ main: null, available: { mainChat: true, takeOver: false } });

  const opened = await api.main();
  expect(opened.status).toBe(200);
  const { session } = await opened.json();
  expect(session.sessionId).not.toBe(f.main.sessionId);
  expect(f.sessions.get(session.sessionId)).toMatchObject({
    id: session.sessionId, location: { directory: session.directory },
    metadata: { openchamber: { automation: { source: 'bot', role: 'main', botId: f.bot.id }, lead: { at: session.createdAt } } },
    permissions: expect.arrayContaining([{ action: '*', resource: '*', effect: 'deny' }]),
  });
  expect(await (await api.main()).json()).toEqual({ session });
  expect(await (await api.chats()).json()).toMatchObject({ main: session, items: [], available: { mainChat: true, takeOver: false } });
  expect(f.created.length - before).toBe(1);
  expect(f.h.records.size).toBe(0);
  expect(f.instructions.has(KNOWLEDGE_ENTRY_KEYS.lead)).toBe(true);
});

it('adopts a retained local identity and history before advertising it and reuses the acknowledgement', async () => {
  const f = await fixture();
  const request = (await f.mains.readyCaptures())[0];
  const file = path.join(f.dataDir, 'bots/main-sessions', `${digestMutationInput({ botId: f.bot.id })}.json`);
  await fs.writeFile(file, JSON.stringify({ state: 'ready', capture: { ...request.capture, session: f.main } }));
  await fs.rm(path.join(f.deps.dataDir, 'bots/agent-main-executions'), { recursive: true });
  const history = [{ id: 'msg_retained', type: 'user', text: 'Keep this conversation.' }];
  f.nativeApp.get('/api/session/:id/message', (req, res) =>
    res.json({ data: req.params.id === f.main.sessionId ? history : [], cursor: {} }));
  const api = routes(f);
  expect(await (await api.chats()).json()).toMatchObject({ main: null });
  const before = f.requests.length;
  const [first, second] = await Promise.all([api.main(), api.main()]);

  expect(first.status).toBe(200);
  expect(second.status).toBe(200);
  expect(await first.json()).toEqual({ session: f.main });
  expect(await second.json()).toEqual({ session: f.main });
  expect(await (await api.chats()).json()).toMatchObject({ main: f.main, items: [] });
  const transcript = await f.request(`/api/session/${f.main.sessionId}/message`, { method: 'GET' });
  expect(await transcript.json()).toMatchObject({ data: history });
  expect(f.requests.slice(before).filter(({ operation }) => operation === 'main-adopt')).toHaveLength(1);
  expect(f.requests.slice(before).filter(({ operation }) => operation === 'main-ensure' || operation === 'session-select')).toEqual([]);
  expect(f.created.map(({ id }) => id)).toEqual([f.main.sessionId]);
  expect(f.h.records.size).toBe(0);
});

it.each(['disabled', 'revoked', 'unregistered'])('preserves the acknowledged mapping and refuses reopening when %s', async (condition) => {
  const f = await fixture();
  switch (condition) {
    case 'disabled': await f.updateBot((bot) => ({ ...bot, enabled: false })); break;
    case 'revoked': await f.updateBot((bot) => ({ ...bot, projects: {} })); break;
    case 'unregistered': f.h.state.projects = []; break;
    default: throw new Error(`Unexpected condition ${condition}`);
  }
  const api = routes(f);
  const main = await api.main();

  expect(main.status).toBe(409);
  expect(await main.json()).toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  expect(await (await api.chats()).json()).toMatchObject({ main: f.main, available: { mainChat: true, takeOver: false } });
  expect(f.created.map(({ id }) => id)).toEqual([f.main.sessionId]);
  expect(f.h.records.size).toBe(0);
});

it.each([
  ['not ready', { start: false }, 503, 'BOT_HOST_NOT_READY'],
  ['unmounted', { splitMain: false }, 501, 'BOT_MAIN_UNAVAILABLE'],
])('refuses public main ensure when the split owner is %s', async (_condition, options, status, code) => {
  const f = await fixture(options);
  const main = await routes(f).main();

  expect(main.status).toBe(status);
  expect(await main.json()).toMatchObject({ code });
  if (options.start === false) {
    expect((await routes(f).chats()).status).toBe(503);
  } else {
    expect(await (await routes(f).chats()).json()).toMatchObject({ main: null, available: { mainChat: false, takeOver: false } });
  }
  expect(f.h.records.size).toBe(0);
  expect(f.created).toHaveLength(1);
});

it('requires owner authentication for public main discovery and ensure', async () => {
  const f = await fixture();
  for (const method of ['GET', 'POST']) {
    const suffix = method === 'GET' ? 'chats' : 'main';
    const response = await f.request(`/api/bots/${f.bot.id}/${suffix}`, { method, authenticated: false, directory: null });
    expect(response.status).toBe(401);
  }
  expect(f.created).toHaveLength(1);
});
