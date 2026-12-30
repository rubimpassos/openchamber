import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let createMcpToolsRuntime, registerMcpToolRoutes, isReadOnlyTool, root, configFile;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-tools-'));
  configFile = path.join(root, 'config', 'opencode.json');
  await fs.mkdir(path.dirname(configFile));
  vi.stubEnv('OPENCODE_CONFIG_DIR', path.dirname(configFile));
  vi.stubEnv('OPENCODE_CONFIG', '');
  vi.resetModules();
  ({ createMcpToolsRuntime, isReadOnlyTool } = await import('./runtime.js'));
  ({ registerMcpToolRoutes } = await import('./routes.js'));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

const setup = () => {
  const list = vi.fn(async ({ location } = { location: { directory: root } }) => ({ location, data: [{ name: 'my.server', status: { status: 'connected' } }] }));
  const resolveProjectDirectory = vi.fn(async (id) => ({ a: '/a', b: '/b' })[id]);
  let external = false;
  const approvals = [];
  const saved = {
    list: async () => [...approvals],
    remove: async ({ id }) => { approvals.splice(approvals.findIndex((approval) => approval.id === id), 1); },
  };
  const runtime = createMcpToolsRuntime({
    resolveProjectDirectory,
    createClient: () => ({ mcp: { list }, permission: { saved }, location: { get: async ({ location }) => ({ project: { id: `id:${location.directory}` } }) } }),
    isExternalOpenCode: () => external,
  });
  const app = express();
  app.use(express.json());
  registerMcpToolRoutes(app, {
    mcpToolsRuntime: runtime,
    dataDir: path.join(root, 'private'),
    resolveOptionalProjectDirectory: async (req) => ({ directory: req.query.directory ?? null }),
  });
  return { runtime, app, list, approvals, resolveProjectDirectory, external: () => { external = true; } };
};

describe('project MCP catalog', () => {
  it('isolates reports and scopes a single SDK read to the requested project', async () => {
    const { runtime, app, list, resolveProjectDirectory } = setup();
    runtime.report({ directory: '/a', tools: [{ namespace: 'my.server', name: 'find.issue', description: 'Find issues', ignored: true }, { namespace: 'other', name: 'ignored', description: '' }] });
    const a = await request(app).get('/api/projects/a/mcp-tools').expect(200);
    expect(a.body).toEqual({ status: 'ready', servers: [{ name: 'my.server', status: 'connected', tools: [{ name: 'find.issue', description: 'Find issues' }] }] });
    expect(list).toHaveBeenCalledExactlyOnceWith({ location: { directory: '/a' } });
    expect(resolveProjectDirectory).toHaveBeenCalledExactlyOnceWith('a');
    const b = await request(app).get('/api/projects/b/mcp-tools').expect(200);
    expect(b.body).toEqual({ status: 'loading', servers: [{ name: 'my.server', status: 'connected', tools: [] }] });
    runtime.report({ directory: '/b', tools: [] });
    expect((await request(app).get('/api/projects/b/mcp-tools')).body.status).toBe('ready');
  });

  it('preserves ready empty, current server statuses and external manual-name mode', async () => {
    const { runtime, app, list, external } = setup();
    list.mockResolvedValueOnce({ location: { directory: '/a' }, data: [] });
    expect((await request(app).get('/api/projects/a/mcp-tools')).body).toEqual({ status: 'loading', servers: [] });
    runtime.report({ directory: '/a', tools: [] });
    list.mockResolvedValueOnce({ location: { directory: '/a' }, data: [] });
    expect((await request(app).get('/api/projects/a/mcp-tools')).body).toEqual({ status: 'ready', servers: [] });
    list.mockResolvedValueOnce({ location: { directory: '/a' }, data: [{ name: 'my.server', status: { status: 'failed', error: 'unavailable' } }] });
    expect((await request(app).get('/api/projects/a/mcp-tools')).body.servers[0].status).toBe('failed');
    runtime.report({ directory: '/a', tools: [{ namespace: 'my_server', name: 'find', description: '' }] });
    external();
    expect((await request(app).get('/api/projects/a/mcp-tools')).body).toEqual({ status: 'external', servers: [{ name: 'my.server', status: 'connected', tools: [] }] });
  });

  it('returns failures without erasing authoritative reports or accepting malformed SDK success', async () => {
    const { runtime, app, list } = setup();
    const report = { directory: '/a', tools: [{ namespace: 'my_server', name: 'find', description: 'Known' }] };
    runtime.report(report);
    for (const tools of [null, [{}], [{ ...report.tools[0], description: 'x'.repeat(16_385) }], Array(10_001).fill(report.tools[0])]) {
      expect(() => runtime.report({ directory: '/a', tools })).toThrow();
    }
    expect(() => runtime.report({ directory: 'relative', tools: [] })).toThrow();
    list.mockRejectedValueOnce(new Error('Offline'));
    await request(app).get('/api/projects/a/mcp-tools').expect(502);
    list.mockResolvedValueOnce({ location: { directory: '/b' }, data: [] });
    await request(app).get('/api/projects/a/mcp-tools').expect(502);
    list.mockResolvedValueOnce({ location: { directory: '/a' }, data: null });
    await request(app).get('/api/projects/a/mcp-tools').expect(502);
    const recovered = await request(app).get('/api/projects/a/mcp-tools').expect(200);
    expect(recovered.body.servers[0].tools).toEqual([{ name: 'find', description: 'Known' }]);
    await request(app).get('/api/projects/missing/mcp-tools').expect(404);
  });
});

describe('tool permissions of one MCP server', () => {
  const tools = '/api/config/mcp/my.server/tools';
  const report = (runtime, directory) => runtime.report({ directory, tools: [
    { namespace: 'my_server', name: 'getIssue', description: 'Reads', repeatable: true },
    { namespace: 'my_server', name: 'find.page', description: 'Finds' },
    { namespace: 'other', name: 'getIssue', description: 'Elsewhere' },
  ] });
  const effectsOf = ({ body }) => Object.fromEntries(body.tools.map((tool) => [tool.name, tool.effect]));

  it('lists only the server and folder asked for, with what each tool may do', async () => {
    const { app, runtime, external } = setup();
    expect((await request(app).get(tools).query({ directory: root })).body).toEqual({ status: 'loading', server: 'connected', tools: [] });
    report(runtime, root);
    expect((await request(app).get(tools).query({ directory: root })).body).toEqual({ status: 'ready', server: 'connected', tools: [
      { name: 'getIssue', description: 'Reads', readOnly: true, effect: 'allow' },
      { name: 'find.page', description: 'Finds', readOnly: false, effect: 'allow' },
    ] });
    expect((await request(app).get('/api/config/mcp/absent/tools').query({ directory: root })).body).toEqual({ status: 'ready', server: null, tools: [] });
    external();
    expect((await request(app).get(tools).query({ directory: root })).body).toMatchObject({ status: 'external', tools: [] });
  });

  it('saves the choices under the names OpenCode checks and leaves other rules alone', async () => {
    const { app, runtime } = setup();
    report(runtime, root);
    const kept = [{ action: 'shell', resource: 'rm *', effect: 'deny' }, { action: 'my_server_*', resource: '*', effect: 'ask' }];
    await fs.writeFile(configFile, JSON.stringify({ model: 'a/b', permissions: kept }));
    expect(effectsOf(await request(app).get(tools).query({ directory: root }))).toEqual({ getIssue: 'ask', 'find.page': 'ask' });

    const saved = await request(app).put(tools).query({ directory: root, scope: 'global' }).send({ effects: { getIssue: 'allow', 'find.page': 'deny' } }).expect(200);
    expect(effectsOf(saved)).toEqual({ getIssue: 'allow', 'find.page': 'deny' });
    expect(JSON.parse(await fs.readFile(configFile, 'utf8'))).toEqual({ model: 'a/b', permissions: [
      ...kept, { action: 'my_server_getIssue', resource: '*', effect: 'allow' }, { action: 'my_server_find_page', resource: '*', effect: 'deny' },
    ] });

    await request(app).put(tools).query({ directory: root, scope: 'global' }).send({ effects: { getIssue: 'ask', 'find.page': 'ask' } }).expect(200);
    expect(JSON.parse(await fs.readFile(configFile, 'utf8')).permissions).toEqual(kept);
    await request(app).put(tools).send({ effects: { getIssue: 'sometimes' } }).expect(400);
  });

  it('keeps a choice for one project out of the choices for every project', async () => {
    const { app, runtime, approvals } = setup();
    const project = path.join(root, 'project');
    const other = path.join(root, 'other');
    for (const directory of [project, other]) {
      await fs.mkdir(directory);
      report(runtime, directory);
    }
    const everywhere = { scope: 'global' };
    approvals.push({ id: 'here', action: 'my_server_getIssue', projectID: `id:${project}` }, { id: 'there', action: 'my_server_getIssue', projectID: `id:${other}` });
    const choose = (query, effects) => request(app).put(tools).query(query).send({ effects }).expect(200);
    const read = async (query) => effectsOf(await request(app).get(tools).query(query));

    expect(effectsOf(await choose({ directory: project }, { getIssue: 'ask', 'find.page': 'deny' }))).toEqual({ getIssue: 'ask', 'find.page': 'deny' });
    expect(approvals.map(({ id }) => id)).toEqual(['there']);
    expect(await read({ directory: other })).toEqual({ getIssue: 'allow', 'find.page': 'allow' });
    expect(await read({ directory: project, ...everywhere })).toEqual({ getIssue: 'allow', 'find.page': 'allow' });
    await expect(fs.stat(configFile)).rejects.toThrow();
    await expect(fs.readdir(project)).resolves.toEqual([]);

    await choose({ directory: project, ...everywhere }, { getIssue: 'deny' });
    expect(await read({ directory: other })).toEqual({ getIssue: 'deny', 'find.page': 'allow' });
    expect(await read({ directory: project })).toEqual({ getIssue: 'ask', 'find.page': 'deny' });

    await choose({ directory: project }, { getIssue: 'deny' });
    await choose({ directory: project, ...everywhere }, { getIssue: 'allow' });
    expect(await read({ directory: project })).toEqual({ getIssue: 'allow', 'find.page': 'deny' });
  });

  it('shows the rule a project sets over the choice for every project', async () => {
    const { app, runtime } = setup();
    report(runtime, root);
    await fs.writeFile(path.join(root, 'opencode.json'), JSON.stringify({ permission: { my_server_getIssue: 'deny' } }));
    const saved = await request(app).put(tools).query({ directory: root }).send({ effects: { getIssue: 'ask' } }).expect(200);
    expect(effectsOf(saved)).toEqual({ getIssue: 'deny', 'find.page': 'allow' });
  });

  it('reads every config file of a project, as OpenCode does', async () => {
    const { app, runtime } = setup();
    const project = path.join(root, 'project');
    await fs.mkdir(path.join(project, '.opencode'), { recursive: true });
    report(runtime, project);
    await fs.writeFile(path.join(project, '.opencode', 'opencode.json'), '{}');
    await fs.writeFile(path.join(project, 'opencode.json'), JSON.stringify({ permissions: [{ action: 'my_server_getIssue', resource: '*', effect: 'allow' }] }));
    const saved = await request(app).put(tools).query({ directory: project }).send({ effects: { getIssue: 'deny' } }).expect(200);
    expect(effectsOf(saved)).toEqual({ getIssue: 'allow', 'find.page': 'allow' });
  });

  it('changes the global file whose rule decides', async () => {
    const { app, runtime } = setup();
    report(runtime, root);
    const deciding = path.join(path.dirname(configFile), 'opencode.jsonc');
    await fs.writeFile(configFile, '{}');
    await fs.writeFile(deciding, '{\n  // Reads are fine\n  "permissions": [{ "action": "my_server_get*", "resource": "*", "effect": "allow" }]\n}\n');
    const saved = await request(app).put(tools).query({ directory: root, scope: 'global' }).send({ effects: { getIssue: 'deny', 'find.page': 'ask' } }).expect(200);
    expect(effectsOf(saved)).toEqual({ getIssue: 'deny', 'find.page': 'ask' });
    expect(JSON.parse(await fs.readFile(configFile, 'utf8')).permissions).toEqual([{ action: 'my_server_find_page', resource: '*', effect: 'ask' }]);
    expect(await fs.readFile(deciding, 'utf8')).toContain('// Reads are fine');
  });

  it('saves nothing when earlier approvals cannot be taken back', async () => {
    const { app, runtime, approvals } = setup();
    report(runtime, root);
    approvals.push({ get id() { throw new Error('offline'); }, action: 'my_server_getIssue' });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await request(app).put(tools).query({ scope: 'global' }).send({ effects: { getIssue: 'ask' } }).expect(500);
    await expect(fs.stat(configFile)).rejects.toThrow();
  });

  it('asks again after an earlier "always allow" once the tool is set to ask', async () => {
    const { app, runtime, approvals } = setup();
    report(runtime, root);
    approvals.push({ id: 'one', action: 'my_server_getIssue' }, { id: 'two', action: 'my_server_find_page' }, { id: 'three', action: 'my_server_getIssue' });
    const saved = await request(app).put(tools).send({ effects: { getIssue: 'ask', 'find.page': 'allow' } }).expect(200);
    expect(effectsOf(saved)).toEqual({ getIssue: 'ask', 'find.page': 'allow' });
    expect(approvals.map(({ id }) => id)).toEqual(['two']);
  });

  it.each([
    ['getJiraIssue', true, true], ['notion-search', true, true], ['resolve-library-id', true, true], ['get_updated_items', true, true],
    ['update_issue', true, false], ['notion-update-page', true, false], ['getJiraIssue', undefined, false],
  ])('%s with repeatable=%s is read-only: %s', (name, repeatable, expected) => {
    expect(isReadOnlyTool({ name, repeatable })).toBe(expected);
  });
});
