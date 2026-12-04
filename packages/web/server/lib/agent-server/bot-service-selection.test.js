import { describe, expect, it } from 'vitest';
import { createOpenCodeClient } from '../openchamber-sessions/opencode-client.js';
import { createBotServiceCall } from './bot-service-call.js';
import { fixture } from './bot-service-main.test-support.js';
import { checkedBotServiceReply } from './bot-service-codec.js';

const selectionFixture = async () => {
  const reads = [];
  const state = { models: true, agents: true, configModel: 'catalog/config', settings: {} };
  const models = ['project', 'global', 'bound', 'explicit', 'config', 'remembered'].map((id) => ({
    providerID: 'catalog', id, modelID: `upstream-${id}`,
    variants: ['low', 'high'].map((id) => ({ id })),
  }));
  const f = await fixture({ configureExecution: () => ({
    clientFor: (directory) => createOpenCodeClient({
      baseUrl: 'http://selection.test', directory,
      fetchImpl: async (url, init) => {
        const route = new URL(url).pathname;
        reads.push({ route, directory: decodeURIComponent(new Headers(init.headers).get('x-opencode-directory')) });
        switch (route) {
          case '/api/model': return state.models ? Response.json({ data: state.models === 'empty' ? [] : models }) : new Response(null, { status: 503 });
          case '/api/agent': return state.agents ? Response.json({ data: [
            { id: 'build', mode: 'primary' },
            { id: 'reader', mode: 'primary', model: { providerID: 'catalog', id: 'bound', variant: 'high' } },
            { id: 'worker', mode: 'subagent' },
          ] }) : new Response(null, { status: 503 });
          case '/api/config': return Response.json([{ info: { default_agent: 'build', model: state.configModel } }]);
          default: throw new Error(`Selection must not access ${route}`);
        }
      },
    }),
  }) });
  f.deps.readSettings = async () => ({ projects: [{ ...f.project, defaultAgent: 'reader',
    defaultModel: 'catalog/project', defaultVariant: 'high', ...state.projectDefaults }],
    defaultAgent: 'build', defaultModel: 'catalog/global', defaultVariant: 'low', ...state.settings });
  const call = createBotServiceCall(f.upstream);
  return { ...f, reads, state, select: (input = {}) => call('session-select', { projectId: f.project.id, ...input }) };
};

describe('private project session selection', () => {
  it('resolves explicit upstream references to catalog IDs in the registered directory without session writes', async () => {
    const f = await selectionFixture();

    const selected = await f.select({ model: { providerID: 'catalog', modelID: 'upstream-explicit' },
      agent: 'reader', variant: 'low' });

    expect(selected).toEqual({ projectId: f.project.id,
      selection: { providerID: 'catalog', modelID: 'explicit', agent: 'reader', variant: 'low' } });
    expect(f.reads.every(({ directory }) => directory === f.project.path)).toBe(true);
    expect([...new Set(f.reads.map(({ route }) => route))].sort()).toEqual(['/api/agent', '/api/config', '/api/model']);
    expect(f.created).toEqual([]);
  });

  it.each([
    ['project', {}, {}, {}, { modelID: 'project', agent: 'reader', variant: 'high' }],
    ['global', {}, { defaultAgent: '', defaultModel: '', defaultVariant: '' }, {}, { modelID: 'global', agent: 'build', variant: 'low' }],
    ['named agent', { agent: 'reader' }, {}, {}, { modelID: 'bound', agent: 'reader', variant: 'high' }],
    ['OpenCode', {}, { defaultAgent: '', defaultModel: '', defaultVariant: '' }, { defaultModel: '', defaultVariant: '' },
      { modelID: 'config', agent: 'build' }],
  ])('preserves %s default precedence', async (_name, input, projectDefaults, settings, selected) => {
    const f = await selectionFixture();
    Object.assign(f.state, { projectDefaults, settings });

    expect(await f.select(input)).toEqual({ projectId: f.project.id, selection: { providerID: 'catalog', ...selected } });
  });

  it('skips remembered Auto and selects a concrete catalog fallback', async () => {
    const f = await selectionFixture();
    Object.assign(f.state, { configModel: null,
      projectDefaults: { defaultAgent: '', defaultModel: '', defaultVariant: '' },
      settings: { defaultModel: '', defaultVariant: '', lastSelectedModel: 'openchamber/auto' } });

    expect(await f.select()).toEqual({ projectId: f.project.id,
      selection: { providerID: 'catalog', modelID: 'project', agent: 'build' } });
  });

  it.each([
    [{ model: { providerID: 'catalog', modelID: 'missing' }, agent: 'build' }, 400],
    [{ model: { providerID: 'catalog', modelID: 'explicit' }, agent: 'missing' }, 400],
    [{ model: { providerID: 'catalog', modelID: 'explicit' }, agent: 'worker' }, 400],
    [{ model: { providerID: 'catalog', modelID: 'explicit' }, agent: 'build', variant: 'missing' }, 400],
    [{ model: { providerID: 'openchamber', modelID: 'auto' } }, 400],
  ])('refuses invalid or non-concrete choices %j', async (input, status) => {
    const f = await selectionFixture();
    await expect(f.select(input)).rejects.toMatchObject({ status });
  });

  it.each([['models', false], ['models', 'empty'], ['agents', false]])('refuses unavailable %s = %s even with a fully explicit selection', async (catalog, value) => {
    const f = await selectionFixture();
    f.state[catalog] = value;
    await expect(f.select({ model: { providerID: 'catalog', modelID: 'explicit' }, agent: 'build', variant: 'low' }))
      .rejects.toMatchObject({ status: 503 });
  });

  it('refuses Auto configured as the project default', async () => {
    const f = await selectionFixture();
    f.state.projectDefaults = { defaultModel: 'openchamber/auto' };
    await expect(f.select()).rejects.toMatchObject({ code: 'BOT_SELECTION_CONCRETE_MODEL_REQUIRED', status: 400 });
  });

  it.each([
    ['unknown', (f) => ({ projectId: 'unknown' })],
    ['registry mismatch', (f) => { f.deps.listProjects = async () => [{ ...f.project, id: 'other' }]; return {}; }],
    ['settings mismatch', (f) => {
      f.deps.listProjects = async () => [f.project];
      f.deps.readSettings = async () => ({ projects: [{ ...f.project, id: 'other' }] });
      return {};
    }],
    ['duplicate', (f) => { f.deps.listProjects = async () => [f.project, f.project]; return {}; }],
  ])('refuses %s projects before reading catalogs', async (_name, configure) => {
    const f = await selectionFixture();
    await expect(f.select(configure(f))).rejects.toMatchObject({ code: 'agent_project_unregistered', status: 403 });
    expect(f.reads).toEqual([]);
  });

  it.each([
    { directory: '/untrusted' }, { metadata: {} }, { permissions: [] }, { prompt: 'Run' },
    { projectId: '' }, { agent: 'a'.repeat(257) }, { variant: 'v'.repeat(257) },
    { model: { providerID: 'p'.repeat(257), modelID: 'm' } },
    { model: { providerID: 'p', modelID: 'm', directory: '/untrusted' } },
  ])('rejects unbounded or authority-bearing input %j', async (input) => {
    const f = await selectionFixture();
    const response = await f.send('session-select', { projectId: f.project.id, ...input });
    expect(response.status).toBe(400);
    expect(f.reads).toEqual([]);
  });

  it.each([
    ['other', { providerID: 'catalog', modelID: 'explicit', agent: 'build' }, 'BOT_EXECUTION_UNRELATED_REPLY'],
    ['requested', { providerID: 'openchamber', modelID: 'auto', agent: 'build' }, 'BOT_EXECUTION_INVALID_RESPONSE'],
  ])('rejects unrelated or non-concrete replies for %s', (projectId, selection, code) => {
    expect(() => checkedBotServiceReply('session-select', { projectId: 'requested' }, {
      projectId, selection,
    })).toThrow(code);
  });
});
