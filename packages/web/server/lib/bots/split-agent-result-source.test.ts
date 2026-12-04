import http from 'node:http';
import express from 'express';
import { afterEach, expect, it } from 'vitest';
import { z } from 'zod';
import { createAgentUpstream } from '../agent-server/agent-upstream.js';
import { createUiAuth } from '../ui-auth/ui-auth.js';
import { readDispatchOutcome } from '../dispatch-results/runtime.js';
import { botDefinitionSchema } from './config.js';
import { allocateBotMainSession } from './main-sessions.js';
import { createSplitAgentResultSource } from './split-agent-result-source.js';
import type { SplitAgentResultAdmission } from './split-agent-result-source.js';
import type { BotWorkSessionBinding } from './work-sessions.js';
import { isString } from '../shared/guards.js';

type FixtureLineage = { parentID: string | null };

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const sessionId = 'ses_calculator1234';
const directory = '/agent/canonical/calculator';
const projectPath = '/agent/registered/calculator-link';
const query = { limit: 50, order: 'desc' } as const;

async function fixture() {
  const bot = botDefinitionSchema.parse({ id: 'calculator', name: 'Calculator', mission: 'Add numbers',
    projects: { setup: 'read', calculator: 'read' } });
  const main = { projectId: 'setup', capture: allocateBotMainSession(bot.id, {
    title: 'Calculator', selection: { providerID: 'fixture', modelID: 'arithmetic', agent: 'build' },
  }, 17) };
  const work: BotWorkSessionBinding = {
    sessionId, directory, botId: bot.id, projectId: 'calculator', role: 'work',
    mainSessionId: main.capture.session.sessionId, parentSessionId: main.capture.session.sessionId,
    agent: { projectDirectory: projectPath },
  };
  const current = { bot, main, work, project: { id: 'calculator', path: projectPath } };
  const lineage: FixtureLineage = { parentID: null };
  const info = { ...lineage, id: sessionId, location: { directory }, title: '2 + 3',
    time: { archived: null }, metadata: { openchamber: {
      kind: 'operator-child', parentID: main.capture.session.sessionId,
      automation: { source: 'bot', role: 'work', botId: bot.id,
        projectId: work.projectId, mainSessionId: work.mainSessionId },
    } } };
  const records = [
    { id: 'idle_done', type: 'idle', outcome: 'succeeded', time: { created: 20 } },
    { id: 'msg_answer', type: 'assistant', time: { created: 19 },
      content: [{ type: 'text', text: '2 + 3 = 5' }] },
  ];
  const requests: string[] = []; const headers: string[] = []; const cookies: string[] = [];
  const entered = Promise.withResolvers<void>();
  const state = { current: true, admitted: true, active: false, status: 200, oversized: false,
    malformed: false, holdRead: false, afterRead: () => {}, afterMessages: () => {},
    spaces: new Set<string>(), requests, headers, cookies };
  const auth = createUiAuth({ password: 'disposable-calculator-fixture' });
  cleanups.push(() => auth.dispose());
  const app = express();
  app.post('/auth/session', express.json(), auth.handleSessionCreate);
  app.use('/api', auth.requireAuth, (req, _res, next) => {
    state.requests.push(`${req.method} ${req.originalUrl}`);
    state.headers.push(req.get('x-opencode-directory') ?? '');
    state.cookies.push(req.headers.cookie ?? '');
    next();
  });
  app.get('/api/session/active', (_req, res) => res.json({
    data: Object.assign({}, state.active ? { [sessionId]: { type: 'running' } } : undefined,
      { ses_unrelated: { type: 'running' } }),
  }));
  app.get('/api/session/:id/message', (req, res) => {
    if (req.params.id !== sessionId || req.query.order !== 'desc' || req.query.limit !== '50') {
      res.status(400).end(); return;
    }
    if (state.status !== 200) { res.status(state.status).json({ message: 'Fixture unavailable' }); return; }
    res.json(state.malformed ? {} : { data: state.oversized ? Array.from({ length: 51 }, () => records[0]) : records,
      cursor: { next: 'must-not-follow', previous: null } });
    state.afterMessages();
  });
  app.get('/api/session/:id', (req, res) => {
    if (req.params.id !== sessionId) { res.status(404).end(); return; }
    if (state.holdRead) { entered.resolve(); return; }
    res.json({ data: info }); state.afterRead();
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise<void>((resolve, reject) => {
    server.closeAllConnections(); server.close((error) => error ? reject(error) : resolve());
  }));
  const address = server.address();
  if (!address || isString(address)) throw new TypeError('Expected a loopback TCP peer');
  const upstream = createAgentUpstream({ url: `http://127.0.0.1:${address.port}`, token: 'disposable-calculator-fixture' });
  cleanups.push(() => upstream.close());
  const admission: SplitAgentResultAdmission = {
    isSpaceSession: (id) => state.spaces.has(id),
    withCurrent: async (id, operation) => {
      if (id !== sessionId || !state.admitted) throw new TypeError('Current admission refused');
      return operation(state.current ? current : null);
    },
  };
  const resolve = createSplitAgentResultSource(upstream, admission);
  return { upstream, admission, resolve, state, current, info, records, entered };
}

it('reads the exact canonical calculator root through authenticated SDK transport and strips child presentation links', async () => {
  const f = await fixture();
  const source = await f.resolve(sessionId);
  const statuses = await source.fetchActiveSessionStatuses();
  const session = await source.readSession(sessionId);
  const page = z.object({ data: z.array(z.unknown()) }).parse(await source.readMessages(sessionId, query));

  expect(statuses).toEqual({});
  expect(session).toEqual({ id: sessionId, title: '2 + 3', location: { directory }, parentID: null, time: { archived: null } });
  expect(page).toEqual({ data: f.records });
  expect(readDispatchOutcome(page.data, 18)).toEqual({ state: 'completed', text: '2 + 3 = 5', errorMessage: '' });
  expect(source.id).toBe(`agent:${f.upstream.origin}`);
  expect(f.state.requests).toEqual([
    `GET /api/session/${sessionId}`, 'GET /api/session/active', `GET /api/session/${sessionId}`,
    `GET /api/session/${sessionId}`, `GET /api/session/${sessionId}/message?limit=50&order=desc`,
  ]);
  expect(f.state.headers).toEqual(Array(5).fill(encodeURIComponent(directory)));
  expect(f.state.cookies).toHaveLength(5);
  expect(f.state.cookies.every((cookie) => /^oc_ui_session(?:_\d+)?=/.test(cookie))).toBe(true);
});

it('returns only the bound running status from the SDK global active map', async () => {
  const f = await fixture(); f.state.active = true;
  const source = await f.resolve(sessionId);
  expect(await source.fetchActiveSessionStatuses()).toEqual({ [sessionId]: { type: 'running' } });
});

type Fixture = Awaited<ReturnType<typeof fixture>>;
type OwnerCase = { readonly name: string; readonly change: (f: Fixture) => void };
const ownerCases: readonly OwnerCase[] = [
  { name: 'missing acknowledgement', change: (f) => { f.state.current = false; } },
  { name: 'required current admission', change: (f) => { f.state.admitted = false; } },
  { name: 'disabled Bot', change: (f) => { f.current.bot.enabled = false; } },
  { name: 'isolation change', change: (f) => { f.current.bot.isolated = true; } },
  { name: 'work grant', change: (f) => { delete f.current.bot.projects.calculator; } },
  { name: 'main grant', change: (f) => { delete f.current.bot.projects.setup; } },
  { name: 'registered path', change: (f) => { f.current.project.path = directory; } },
  { name: 'replacement main', change: (f) => { f.current.main.capture.session.createdAt += 1; } },
  { name: 'binding directory', change: (f) => { f.current.work.directory = '/agent/elsewhere'; } },
  { name: 'binding identity', change: (f) => { f.current.work.sessionId = 'ses_other'; } },
  { name: 'Bot association', change: (f) => { f.current.work.botId = 'other'; } },
  { name: 'project association', change: (f) => { f.current.work.projectId = 'other'; } },
  { name: 'main association', change: (f) => { f.current.work.mainSessionId = 'ses_other'; } },
  { name: 'parent association', change: (f) => { f.current.work.parentSessionId = 'ses_other'; } },
  { name: 'auxiliary binding', change: (f) => { f.current.work.role = 'auxiliary'; } },
  { name: 'missing agent binding', change: (f) => { delete f.current.work.agent; } },
  { name: 'Space root ID', change: (f) => { f.state.spaces.add(sessionId); } },
  { name: 'Space main ID', change: (f) => { f.state.spaces.add(f.current.work.mainSessionId); } },
  { name: 'Space address', change: (f) => { f.current.work.directory = '/spaces/calculator/workspace'; } },
];
it.each(ownerCases)('refuses $name on every read after source resolution', async ({ change }: OwnerCase) => {
  const f = await fixture(); const source = await f.resolve(sessionId); change(f);
  await expect(source.readSession(sessionId)).rejects.toMatchObject({ status: 503 });
  await expect(source.fetchActiveSessionStatuses()).rejects.toMatchObject({ status: 503 });
  await expect(source.readMessages(sessionId, query)).rejects.toMatchObject({ status: 503 });
  expect(f.state.requests).toEqual([]);
});

const nativeCases: readonly OwnerCase[] = [
  { name: 'SDK session ID', change: (f) => { f.info.id = 'ses_other'; } },
  { name: 'native directory', change: (f) => { f.info.location.directory = projectPath; } },
  { name: 'native parent', change: (f) => { f.info.parentID = 'ses_other'; } },
  { name: 'native Bot', change: (f) => { f.info.metadata.openchamber.automation.botId = 'other'; } },
  { name: 'native project', change: (f) => { f.info.metadata.openchamber.automation.projectId = 'other'; } },
  { name: 'native main', change: (f) => { f.info.metadata.openchamber.automation.mainSessionId = 'ses_other'; } },
  { name: 'native role', change: (f) => { f.info.metadata.openchamber.automation.role = 'auxiliary'; } },
];
it.each(nativeCases)('refuses mismatched $name before reading messages', async ({ change }: OwnerCase) => {
  const f = await fixture(); const source = await f.resolve(sessionId); change(f);
  await expect(source.readMessages(sessionId, query)).rejects.toMatchObject({ status: 503 });
  expect(f.state.requests).toEqual([`GET /api/session/${sessionId}`]);
});

it('refuses admission revoked during the native root read before requesting a message page', async () => {
  const f = await fixture(); const source = await f.resolve(sessionId);
  f.state.afterRead = () => { f.state.admitted = false; };
  await expect(source.readMessages(sessionId, query)).rejects.toMatchObject({ status: 503 });
  expect(f.state.requests).toEqual([`GET /api/session/${sessionId}`]);
});

it('withholds a message page when its project grant is revoked during the read', async () => {
  const f = await fixture(); const source = await f.resolve(sessionId);
  f.state.afterMessages = () => { delete f.current.bot.projects.calculator; };
  await expect(source.readMessages(sessionId, query)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
});

it.each([404, 409, 500])('keeps a native message failure %s unavailable to the collector', async (status: number) => {
  const f = await fixture(); f.state.status = status; const source = await f.resolve(sessionId);
  await expect(source.readMessages(sessionId, query)).rejects.toMatchObject({ status: 503 });
});

it.each(['oversized', 'malformed'] as const)('rejects a %s message page', async (kind: 'oversized' | 'malformed') => {
  const f = await fixture(); f.state[kind] = true; const source = await f.resolve(sessionId);
  await expect(source.readMessages(sessionId, query)).rejects.toMatchObject({ status: 503 });
});

it('refuses foreign IDs, invalid page limits and receiver operations without making agent requests', async () => {
  const f = await fixture(); const source = await f.resolve(sessionId);
  await expect(source.readSession('ses_other')).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });
  await expect(source.readMessages('ses_other', query)).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });
  for (const limit of [0, 51, 1.5, Number.NaN]) {
    await expect(source.readMessages(sessionId, { ...query, limit })).rejects.toBeInstanceOf(Error);
  }
  expect(() => source.isSessionArchived(sessionId)).toThrow(expect.objectContaining({ code: 'BOT_MAIN_RESULT_RECEIVER_REQUIRED' }));
  await expect(source.sendSynthetic(sessionId, { id: 'msg_calculator1234', delivery: 'steer', resume: true,
    text: '5', description: 'Calculator', metadata: { source: 'openchamber-session', sessionID: sessionId, state: 'completed' } }))
    .rejects.toMatchObject({ code: 'BOT_MAIN_RESULT_RECEIVER_REQUIRED' });
  expect(f.state.requests).toEqual([]);
});

it('propagates caller cancellation without starting authenticated agent traffic', async () => {
  const f = await fixture(); const controller = new AbortController();
  const source = await f.resolve(sessionId, { signal: controller.signal });
  controller.abort(new TypeError('Calculator reader stopped'));
  await expect(source.readMessages(sessionId, query)).rejects.toBe(controller.signal.reason);
  expect(f.state.requests).toEqual([]);
});

it('cancels an in-flight SDK read through the authenticated fetch using the supplied control signal', async () => {
  const f = await fixture(); const controller = new AbortController(); f.state.holdRead = true;
  const source = await f.resolve(sessionId, { signal: controller.signal });
  const reading = source.readSession(sessionId);
  const result = (async () => {
    try { await reading; return null; }
    catch (error) {
      if (error instanceof Error) return error;
      throw error;
    }
  })();
  await f.entered.promise;
  const reason = new TypeError('Calculator read cancelled');
  controller.abort(reason);
  await expect(result).resolves.toBe(reason);
});
