import { afterEach, expect, it } from 'vitest';
import request from 'supertest';
import { createWorkFixture } from './work-sessions.test-support.js';
import { botDefinitionSchema } from './config.js';

const fixtures = [];
afterEach(async () => { for (const fixture of fixtures.splice(0)) await fixture.close(); });
async function fixture() {
  const f = await createWorkFixture({ isolated: true, withSpace: true });
  fixtures.push(f);
  const main = (await f.chats.ensureMain('bot')).session;
  const open = (projectId, title) => f.call(main.sessionId, 'session.create', { projectId, title, prompt: 'Read the project.' });
  return { f, main, open };
}

it('lists captured work across granted projects from its recorded backend after restart', async () => {
  const { f, main, open } = await fixture();
  const alpha = await open('alpha', 'Alpha review');
  const beta = await open('beta', 'Beta review');
  f.reopen();
  f.hostRequests.length = 0;

  const result = await f.call(main.sessionId, 'session.list', { mine: true });

  expect(result.sessions.map(({ id }) => id).sort()).toEqual([alpha.sessionId, beta.sessionId].sort());
  expect(result.sessions).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: alpha.sessionId, directory: alpha.directory, status: { type: 'busy' } }),
    expect.objectContaining({ id: beta.sessionId, directory: beta.directory, status: { type: 'busy' } }),
  ]));
  expect(result).toMatchObject({ limit: null, directory: null, archived: 'excluded' });
  expect(result).not.toHaveProperty('incomplete');
  expect(f.hostRequests).toEqual([]);
});

it.each([
  [{}, ['beta', 'alpha'], 10],
  [{ mine: true }, ['beta', 'alpha'], null],
  [{ busy: true }, ['beta'], null],
  [{ query: 'REVIEW beta' }, ['beta'], 10],
  [{ projectId: 'alpha', all: true }, ['archived', 'alpha'], 10],
  [{ all: true, mine: true, limit: 1 }, ['archived'], 1],
  [{ all: true }, ['archived', 'beta', 'alpha'], 10],
])('applies ordinary list filters %j to captured work before the limit', async (input, expected, limit) => {
  const { f, main, open } = await fixture();
  const alpha = await open('alpha', 'Alpha review');
  const beta = await open('beta', 'Beta review');
  const archived = await open('alpha', 'Archived review');
  const work = { alpha, beta, archived };
  for (const [index, key] of ['alpha', 'beta', 'archived'].entries()) {
    f.records.get(work[key].sessionId).time.updated = index + 1;
  }
  delete f.active[alpha.sessionId];
  await request(f.childRoutes).post('/api/openchamber/sessions/archive').send({ ids: [archived.sessionId] }).expect(200);
  f.hostRequests.length = 0;

  const result = await f.call(main.sessionId, 'session.list', input);

  expect(result.sessions.map(({ id }) => id)).toEqual(expected.map((key) => work[key].sessionId));
  expect(result.limit).toBe(limit);
  expect(result.archived).toBe(input.all ? 'included' : 'excluded');
  if (input.mine && expected.includes('alpha')) expect(result.sessions.find(({ id }) => id === alpha.sessionId)?.status).toEqual({ type: 'idle' });
  expect(result).not.toHaveProperty('incomplete');
  expect(f.hostRequests).toEqual([]);
});

it('keeps local work alongside placed work without reading host rows for a Space', async () => {
  const { f, main, open } = await fixture();
  const placed = await open('beta', 'Placed review');
  await f.editBot({ isolated: false });
  const local = await open('alpha', 'Local review');
  f.hostRequests.length = 0;

  const result = await f.call(main.sessionId, 'session.list', { mine: true });

  expect(result.sessions.map(({ id }) => id).sort()).toEqual([local.sessionId, placed.sessionId].sort());
  expect(f.hostRequests.filter(({ path }) => path.includes(placed.sessionId) || path === '/api/session')).toEqual([]);
});

it('honors an explicit main-chat directory without reading work in other directories', async () => {
  const { f, main, open } = await fixture();
  const work = await open('alpha', 'Alpha review');
  await f.complete(work.sessionId, 'Project reviewed.', main.sessionId);
  f.spaceRequests.length = 0;
  const directory = f.records.get(main.sessionId).location.directory;

  const result = await f.call(main.sessionId, 'session.list', { directory });

  expect(result.sessions).toEqual([]);
  expect(result).not.toHaveProperty('incomplete');
  expect(f.spaceRequests).toEqual([]);
});

it.each(['stopped', 'status', 'record'])('reports %s Space reads as incomplete and retains healthy siblings', async (failure) => {
  const { f, main, open } = await fixture();
  const alpha = await open('alpha', 'Alpha review');
  const beta = await open('beta', 'Beta review');
  if (failure === 'stopped') f.spaces.find(({ directory }) => directory === beta.directory).state = 'exited';
  if (failure === 'record') f.records.delete(beta.sessionId);
  if (failure === 'status') f.childRoutes.get('/api/session/active', (req, res, next) => {
    if (decodeURIComponent(req.headers['x-opencode-directory']) === beta.directory) return res.status(503).json({ error: 'Unavailable' });
    next();
  });
  f.hostRequests.length = 0;

  const result = await f.call(main.sessionId, 'session.list', { busy: true });

  expect(result.sessions.map(({ id }) => id)).toEqual([alpha.sessionId]);
  expect(result.incomplete).toEqual([{ sessionId: beta.sessionId, directory: beta.directory,
    code: failure === 'status' ? 'SESSION_STATUS_UNAVAILABLE' : 'SESSION_READ_UNAVAILABLE' }]);
  expect(f.hostRequests).toEqual([]);
});

it('retains the row with unknown status when its active map is unavailable', async () => {
  const { f, main, open } = await fixture();
  const alpha = await open('alpha', 'Alpha review');
  f.childRoutes.get('/api/session/active', (_req, res) => res.status(503).json({ error: 'Unavailable' }));

  const result = await f.call(main.sessionId, 'session.list', { withStatus: true });

  expect(result.sessions).toEqual([expect.objectContaining({ id: alpha.sessionId, status: { type: 'unknown' } })]);
  expect(result.incomplete).toEqual([{ sessionId: alpha.sessionId, directory: alpha.directory, code: 'SESSION_STATUS_UNAVAILABLE' }]);
});

it('keeps current Bot grants and direct creator membership across unrelated sibling work', async () => {
  const { f, main, open } = await fixture();
  const alpha = await open('alpha', 'Alpha review');
  const beta = await open('beta', 'Beta review');
  const child = await f.call(beta.sessionId, 'session.create', { ownWork: true, prompt: 'Read a detail.' });
  const { revision } = await f.config.readDefinitions(f.projects.map(({ id }) => id));
  await f.config.createDefinition(botDefinitionSchema.parse({
    id: 'another', name: 'Another Bot', mission: 'Read independently.', isolated: true, projects: { beta: 'read' },
    space: { grants: [{ kind: 'login', provider: 'test' }] },
  }), revision);
  const otherMain = (await f.chats.ensureMain('another')).session;
  await f.call(otherMain.sessionId, 'session.create', { projectId: 'beta', prompt: 'Read independently.' });
  await f.editBot({ projects: { beta: 'read' } });
  f.hostRequests.length = 0;

  const own = await f.call(main.sessionId, 'session.list', { mine: true });
  const granted = await f.call(main.sessionId, 'session.list', {});

  expect(own.sessions.map(({ id }) => id)).toEqual([beta.sessionId]);
  expect(granted.sessions.map(({ id }) => id).sort()).toEqual([beta.sessionId, child.sessionId].sort());
  expect(granted.sessions.map(({ id }) => id)).not.toContain(alpha.sessionId);
  expect(f.hostRequests).toEqual([]);
});
