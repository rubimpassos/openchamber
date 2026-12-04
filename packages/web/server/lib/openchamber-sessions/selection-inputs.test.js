import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchSelectionInputs } from './selection-inputs.js';
import { createSessionSelection } from './selection.js';
import { createOpenCodeClient } from './opencode-client.js';
import { CHATS_SCOPE_PUBLIC_ID } from '../scheduled-tasks/chats-scope.js';

const agents = [{ id: 'build', mode: 'primary' }];

// OpenCode 2.3 on a location it has just built: agent.list answers at once from a registry
// the plugins have not filled yet, model.list answers once they have activated.
const coldLocation = ({ activation = Promise.resolve() } = {}) => {
  let active = false;
  return {
    model: { list: async () => {
      await activation;
      active = true;
      return { data: [] };
    } },
    agent: { list: async () => ({ data: active ? agents : [] }) },
    config: { get: async () => [] },
  };
};

const read = (client) => fetchSelectionInputs({ client, readSettingsFromDiskMigrated: async () => ({}) });

describe('fetchSelectionInputs', () => {
  afterEach(() => vi.useRealTimers());

  it('shares the readiness deadline with the initial model read', async () => {
    vi.useFakeTimers();
    const startedAt = Date.now();
    const entered = Promise.withResolvers();
    const modelReply = Promise.withResolvers();
    const client = { model: { list: () => { entered.resolve(); return modelReply.promise; } },
      agent: { list: async () => ({ data: [] }) }, config: { get: async () => [] } };
    const pending = fetchSelectionInputs({ client, readSettingsFromDiskMigrated: async () => ({}), waitForAgents: true });
    await entered.promise;
    await vi.advanceTimersByTimeAsync(9_950);
    modelReply.resolve({ data: [] });
    const [inputs] = await Promise.all([pending, vi.runAllTimersAsync()]);
    expect(inputs.agents).toEqual([]);
    expect(Date.now() - startedAt).toBe(10_000);
  });

  it('reads the agents of a new location after its plugins have activated', async () => {
    const inputs = await read(coldLocation());
    expect(inputs.agents).toEqual(agents);
    expect(inputs.notReadyReason).toBeNull();
  });

  it("passes on OpenCode's reason when the plugins do not activate in time", async () => {
    const unavailable = { _tag: 'ServiceUnavailableError', service: 'plugin', message: 'Location plugins did not finish activating' };
    const inputs = await read(coldLocation({ activation: Promise.reject(unavailable) }));
    expect(inputs.agents).toEqual([]);
    expect(inputs.notReadyReason).toBe('Location plugins did not finish activating');
  });

  it.each([
    ['a socket error', new Error('socket hang up')],
    ['another unavailable service', { _tag: 'ServiceUnavailableError', service: 'provider', message: 'Provider is starting' }],
  ])('gives no reason for a model read that failed with %s', async (_, failure) => {
    const inputs = await read(coldLocation({ activation: Promise.reject(failure) }));
    expect(inputs.notReadyReason).toBeNull();
  });

  it('skips config entries that are not objects and keeps the usable ones', async () => {
    const client = {
      model: { list: async () => ({ data: [] }) },
      agent: { list: async () => ({ data: [] }) },
      config: { get: async () => [42, 'text', null, { info: { default_agent: 'build' } }] },
    };
    const inputs = await read(client);
    expect(inputs.config).toEqual({ defaultAgent: 'build', defaultModel: null });
  });
});

const selectionFixture = ({ emptyModels = false } = {}) => {
  const directory = '/agent-only/project';
  const requests = [], settingsReads = [];
  const settings = {
    projects: [{ id: 'project', path: '/registered/source', defaultAgent: 'reader', defaultModel: 'agent/project', defaultVariant: 'high' }],
    defaultAgent: 'build', defaultModel: 'agent/global', defaultVariant: 'low',
    chatsDefaultAgent: 'build', chatsDefaultModel: 'agent/chats', chatsDefaultVariant: 'medium',
  };
  const catalog = ['project', 'global', 'bound', 'chats'].map((id) => ({
    providerID: 'agent', id, modelID: `upstream-${id}`, variants: ['low', 'medium', 'high'].map((id) => ({ id })),
  }));
  const client = createOpenCodeClient({
    baseUrl: 'http://selection-agent.test', directory,
    fetchImpl: async (url, init) => {
      const route = new URL(url).pathname;
      requests.push({ route, directory: decodeURIComponent(new Headers(init.headers).get('x-opencode-directory')) });
      switch (route) {
        case '/api/model': return Response.json({ data: emptyModels ? [] : catalog });
        case '/api/agent': return Response.json({ data: [
          { id: 'build', mode: 'primary' },
          { id: 'reader', mode: 'primary', model: { providerID: 'agent', id: 'bound', variant: 'high' } },
        ] });
        case '/api/config': return Response.json({ data: [{ info: { default_agent: 'build', model: 'agent/global#low' } }] });
        default: throw new Error(`Unexpected selection backend request: ${route}`);
      }
    },
  });
  const owner = createSessionSelection({
    clientFor: (requestedDirectory) => {
      if (requestedDirectory !== directory) throw new Error('The selection backend is outside the admitted scope');
      return client;
    },
    readSettings: async (scope) => { settingsReads.push(scope); return settings; },
  });
  return { owner, directory, client, requests, settingsReads, settings };
};

describe('directory-scoped selection owner', () => {
  afterEach(() => vi.restoreAllMocks());
  const request = { requestedModel: null, requestedAgent: null, requestedVariant: null };
  it.each([
    ['project', 'project', {}, 'project', 'reader', 'high'],
    ['global', undefined, {}, 'global', 'build', 'low'],
    ['Chats', CHATS_SCOPE_PUBLIC_ID, {}, 'chats', 'build', 'medium'],
    ['named agent', 'project', { requestedAgent: 'reader' }, 'bound', 'reader', 'high'],
    ['explicit', 'project', { requestedModel: { providerID: 'agent', modelID: 'global' }, requestedAgent: 'reader', requestedVariant: 'low' }, 'global', 'reader', 'low'],
  ])('resolves %s selection from its scoped backend and settings without extra catalog reads', async (_name, projectId, input, modelID, agent, variant) => {
    const f = selectionFixture();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Host OpenCode is unavailable'));

    const selected = await f.owner.selectForSession({
      client: f.client, directory: f.directory, projectId, ...request, ...input,
    });

    expect(selected).toEqual({ model: { providerID: 'agent', modelID }, agent, variant });
    const needsCatalog = input.requestedVariant === undefined;
    expect(f.settingsReads).toEqual(needsCatalog ? [{ directory: f.directory, projectId }] : []);
    expect(f.requests.map(({ route }) => route).sort()).toEqual(needsCatalog ? ['/api/agent', '/api/config', '/api/model'] : []);
    expect(f.requests.every(({ directory }) => directory === f.directory)).toBe(true);
  });

  it.each([
    [true, false, 'unlisted', null],
    [true, true, 'unlisted', 503],
    [false, false, 'unlisted', 400],
    [false, true, 'upstream-project', null],
  ])('retains validation rules with empty catalog %s, required match %s and model %s', async (emptyModels, requireModelMatch, modelID, statusCode) => {
    const f = selectionFixture({ emptyModels });
    const requestedModel = { providerID: 'agent', modelID };
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Host OpenCode is unavailable'));

    const validation = f.owner.validateRequestedSelection({
      directory: f.directory, projectId: 'project', ...request, requestedModel, requireModelMatch,
    });

    if (statusCode) await expect(validation).rejects.toMatchObject({ statusCode });
    else await expect(validation).resolves.toEqual(emptyModels ? requestedModel : { providerID: 'agent', modelID: 'project' });
    expect(f.settingsReads).toEqual([{ directory: f.directory, projectId: 'project' }]);
    expect(f.requests.map(({ route }) => route).sort()).toEqual(['/api/agent', '/api/config', '/api/model']);
    expect(f.requests.every(({ directory }) => directory === f.directory)).toBe(true);
  });

  it('reuses its input snapshot when default selection still needs remembered effort', async () => {
    const f = selectionFixture();
    delete f.settings.projects[0].defaultVariant;
    f.settings.lastUsedEfforts = { 'agent/project': 'medium' };

    const selected = await f.owner.selectForSession({
      client: f.client, directory: f.directory, projectId: 'project', ...request,
    });

    expect(selected).toEqual({ model: { providerID: 'agent', modelID: 'project' }, agent: 'reader', variant: 'medium' });
    expect(f.settingsReads).toEqual([{ directory: f.directory, projectId: 'project' }]);
    expect(f.requests.map(({ route }) => route).sort()).toEqual(['/api/agent', '/api/config', '/api/model']);
  });

  it('leaves an unrequested validation free of client construction and settings reads', async () => {
    const owner = createSessionSelection({
      clientFor: () => { throw new Error('An inactive scope must not be opened'); },
      readSettings: async () => { throw new Error('No settings are needed'); },
    });

    const validated = await owner.validateRequestedSelection({ directory: '/inactive/project', ...request });

    expect(validated).toBeNull();
  });
});
