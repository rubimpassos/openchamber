import fs from 'node:fs';
import path from 'node:path';
import { OpenCode } from '@opencode/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureOpenCodeRuntimeProviders, listModelInfos, resetOpenCodeRuntimeProviders } from './client.js';
import { createSmallModelBackend, SmallModelAdmissionRefusedError, setUnavailableRetryDelaysForTest } from './index.js';

const directory = '/captured/project';
const location = { directory, project: { id: 'p', directory, canonical: directory } };
const model = (id, overrides = {}) => ({
  id, modelID: id, providerID: 'granted', enabled: true,
  limit: { context: 8_000, output: 4_000 }, ...overrides,
});
const missing = { _tag: 'ModelNotFoundError', providerID: 'granted', modelID: 'flash-a' };
const pluginLoading = { _tag: 'ServiceUnavailableError', service: 'plugin' };
const admitted = async () => ({ kind: 'admitted' });

// The real SDK serializes requests and parses responses through this controlled
// OpenCode wire peer. No module substitutes or external providers are involved.
const peer = (name) => {
  const state = {
    models: [model(`flash-${name}`)], titleModel: null, defaultModel: model(`default-${name}`),
    settings: {}, responses: [], requests: [], attempts: [], admit: admitted, catalogError: null,
  };
  const client = OpenCode.make({
    baseUrl: `http://${name}.invalid`,
    headers: { 'x-opencode-directory': encodeURIComponent(directory) },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const route = new URL(request.url).pathname;
      const body = request.method === 'POST' ? await request.json() : null;
      state.requests.push({ route, body, directory: decodeURIComponent(request.headers.get('x-opencode-directory')) });
      let data;
      switch (route) {
        case '/api/model': data = state.models; break;
        case '/api/model/default': data = state.defaultModel; break;
        case '/api/agent/title': data = { model: state.titleModel }; break;
        case '/api/experimental/generate/text': {
          const response = state.responses.shift() ?? { text: 'generated' };
          if (response._tag) return Response.json(response, { status: 503 });
          data = response;
          break;
        }
        default: throw new Error(`Unexpected OpenCode route ${route}`);
      }
      return Response.json({ location, data });
    },
  });
  const backend = () => createSmallModelBackend({
    client, directory,
    readSettings: () => state.settings,
    readModelInfos: async () => {
      if (state.catalogError) throw state.catalogError;
      return (await client.model.list()).data;
    },
    admitGeneration: async (attempt) => {
      state.attempts.push(attempt);
      return state.admit(attempt);
    },
  });
  return { state, client, backend, sends: () => state.requests.filter(({ route }) => route.endsWith('/generate/text')) };
};

beforeEach(() => {
  setUnavailableRetryDelaysForTest([0, 0]);
  resetOpenCodeRuntimeProviders();
  configureOpenCodeRuntimeProviders({
    buildOpenCodeUrl: () => 'http://host.invalid',
    getOpenCodeAuthHeaders: () => ({}),
  });
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Host client must not run'); }));
  fs.writeFileSync(path.join(process.env.OPENCHAMBER_DATA_DIR, 'settings.json'), JSON.stringify({
    smallModelUseDefault: false, smallModelOverride: 'host/host-model',
  }));
});
afterEach(() => {
  setUnavailableRetryDelaysForTest();
  resetOpenCodeRuntimeProviders();
  configureOpenCodeRuntimeProviders(null);
  vi.unstubAllGlobals();
});

describe('captured small-model backends', () => {
  it('selects independently from fresh captured catalogs despite a warm global catalog', async () => {
    const host = peer('host');
    await listModelInfos(host.client, directory);
    const a = peer('a');
    const b = peer('b');
    const first = a.backend();
    const second = b.backend();
    const options = { prompt: 'check progress', preferredProviderID: 'granted', directory: '/host' };

    const results = await Promise.all([first.generateSmallModelText(options), second.generateSmallModelText(options)]);
    a.state.models = [model('flash-new')];
    const refreshed = await first.describeSmallModel(options);

    expect(results.map(({ modelID }) => modelID)).toEqual(['flash-a', 'flash-b']);
    expect(refreshed.modelID).toBe('flash-new');
    expect([...a.state.requests, ...b.state.requests].every((request) => request.directory === directory)).toBe(true);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('uses captured settings and variants for both preview and generation', async () => {
    const a = peer('a');
    const b = peer('b');
    a.state.models = [model('flash-a', { variants: [{ id: 'high' }] })];
    b.state.models = [model('flash-b', { variants: [{ id: 'low' }] })];
    a.state.settings = { smallModelUseDefault: false, smallModelOverride: 'granted/flash-a', smallModelVariant: 'high' };
    b.state.settings = { smallModelUseDefault: false, smallModelOverride: 'granted/flash-b', smallModelVariant: 'low' };
    const first = a.backend();
    const second = b.backend();

    const preview = await first.describeSmallModel();
    const result = await second.generateSmallModelText({ prompt: 'fit objective' });

    expect(preview).toMatchObject({ modelID: 'flash-a', variant: 'high', source: 'settings' });
    expect(result).toMatchObject({ modelID: 'flash-b', source: 'settings' });
    expect(b.sends()[0].body.model.variant).toBe('low');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('keeps title-agent and default selection on each captured client', async () => {
    const a = peer('a');
    const b = peer('b');
    a.state.titleModel = { providerID: 'granted', id: 'title-a', variant: 'high' };

    const [first, second] = await Promise.all([
      a.backend().generateSmallModelText({ prompt: 'fit' }),
      b.backend().generateSmallModelText({ prompt: 'audit' }),
    ]);

    expect(first).toMatchObject({ modelID: 'title-a', source: 'config' });
    expect(second).toMatchObject({ modelID: 'default-b', source: 'default' });
    expect(a.sends()[0].body.model.variant).toBe('high');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('propagates a captured catalog failure without stale data or host fallback', async () => {
    const a = peer('a');
    const backend = a.backend();
    await backend.describeSmallModel();
    a.state.catalogError = new Error('captured catalog unavailable');

    await expect(backend.generateSmallModelText({ prompt: 'audit', preferredProviderID: 'granted' }))
      .rejects.toBe(a.state.catalogError);

    expect(a.sends()).toEqual([]);
    expect(a.state.attempts).toEqual([]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['initial', [], undefined, 0, 0, 0],
    ['catalog', [missing], undefined, 1, 1, 0],
    ['plugin catalog', [pluginLoading], undefined, 1, 1, 0],
    ['structured output', [{ text: 'not JSON' }], {}, 1, 0, 1],
    ['catalog within structured output', [{ text: 'not JSON' }, missing], {}, 2, 1, 1],
  ])('refusal before %s sends no further generation', async (_name, responses, responseSchema, sends, catalogAttempt, structuredOutputAttempt) => {
    const a = peer('a');
    a.state.responses = responses;
    a.state.admit = async ({ attempt }) => ({ kind: attempt === sends ? 'refused' : 'admitted' });
    const backend = a.backend();
    const pending = backend.generateSmallModelText({
      prompt: 'audit', model: 'granted/flash-a', responseSchema, sessionID: 'session-a',
    });

    await expect(pending).rejects.toBeInstanceOf(SmallModelAdmissionRefusedError);
    await expect(pending).rejects.toMatchObject({
      attempt: { providerID: 'granted', modelID: 'flash-a', directory, sessionID: 'session-a',
        attempt: sends, catalogAttempt, structuredOutputAttempt },
    });
    expect(a.sends()).toHaveLength(sends);
    expect(a.state.attempts).toHaveLength(sends + 1);
  });

  it('admits each catalog and structured retry with the exact request and one shared deadline', async () => {
    const a = peer('a');
    a.state.models = [model('flash-a', { variants: [{ id: 'high' }] })];
    a.state.responses = [missing, { text: 'not JSON' }, pluginLoading, { text: '{"done":true}' }];

    const result = await a.backend().generateSmallModelText({
      prompt: ' audit ', system: ' rules ', model: 'granted/flash-a', variant: 'high', responseSchema: {},
    });

    expect(result.text).toBe('{"done":true}');
    expect(a.state.attempts.map(({ attempt, catalogAttempt, structuredOutputAttempt }) =>
      [attempt, catalogAttempt, structuredOutputAttempt])).toEqual([[0, 0, 0], [1, 1, 0], [2, 0, 1], [3, 1, 1]]);
    for (const [index, attempt] of a.state.attempts.entries()) {
      expect(attempt).toMatchObject({ directory, variant: 'high', source: 'request', prompt: a.sends()[index].body.prompt });
      expect(a.sends()[index].body.model).toEqual({ providerID: attempt.providerID, id: attempt.modelID, variant: attempt.variant });
      expect(attempt.signal).toBe(a.state.attempts[0].signal);
    }
  });

  it('keeps a provider preference separate from granted-provider admission', async () => {
    const a = peer('a');
    a.state.settings = { smallModelUseDefault: false, smallModelOverride: 'ungranted/other' };
    a.state.admit = async ({ providerID }) => ({ kind: providerID === 'granted' ? 'admitted' : 'refused' });

    await expect(a.backend().generateSmallModelText({ prompt: 'audit', preferredProviderID: 'granted' }))
      .rejects.toBeInstanceOf(SmallModelAdmissionRefusedError);

    expect(a.state.attempts[0]).toMatchObject({ providerID: 'ungranted', source: 'settings' });
    expect(a.sends()).toEqual([]);
  });

  it('propagates admission exceptions without catalog retry or provider-error conversion', async () => {
    const a = peer('a');
    const failure = Object.assign(new Error('owner unavailable'), pluginLoading);
    a.state.admit = async () => { throw failure; };

    await expect(a.backend().generateSmallModelText({ prompt: 'audit' })).rejects.toBe(failure);

    expect(a.sends()).toEqual([]);
    expect(a.state.attempts).toHaveLength(1);
  });

  it('does not mistake provider error fields for an application refusal', async () => {
    const a = peer('a');
    a.state.responses = [{
      _tag: 'ServiceUnavailableError', service: 'provider', name: 'SmallModelAdmissionRefusedError',
      message: 'provider refused the request',
    }];
    const pending = a.backend().generateSmallModelText({ prompt: 'audit' });

    await expect(pending).rejects.not.toBeInstanceOf(SmallModelAdmissionRefusedError);
    await expect(pending).rejects.toMatchObject({ _tag: 'ServiceUnavailableError', service: 'provider' });
    expect(a.sends()).toHaveLength(1);
  });

  it('honors cancellation while admission is pending before sending', async () => {
    const a = peer('a');
    const controller = new AbortController();
    a.state.admit = async () => { controller.abort(); return { kind: 'admitted' }; };

    await expect(a.backend().generateSmallModelText({ prompt: 'audit', signal: controller.signal })).rejects.toThrow();

    expect(a.sends()).toEqual([]);
  });

  it('lets the admitting owner await each actual send outcome before a structured retry', async () => {
    const a = peer('a');
    const outcomes = [];
    a.state.responses = [{ text: 'not JSON' }, { text: '{"done":true}' }];
    a.state.admit = async () => ({
      kind: 'admitted',
      dispatch: async (submit) => {
        const outcome = await submit();
        outcomes.push(outcome.kind);
        return outcome;
      },
    });

    await a.backend().generateSmallModelText({ prompt: 'audit', responseSchema: {} });

    expect(outcomes).toEqual(['returned', 'returned']);
  });

  it('preserves an owner settlement refusal even after the generation deadline', async () => {
    const a = peer('a');
    a.state.admit = async (context) => ({
      kind: 'admitted',
      dispatch: async (submit) => {
        await submit();
        if (!context.signal.aborted) {
          await new Promise((resolve) => context.signal.addEventListener('abort', resolve, { once: true }));
        }
        throw new SmallModelAdmissionRefusedError(context);
      },
    });

    await expect(a.backend().generateSmallModelText({ prompt: 'Audit', timeoutMs: 20 }))
      .rejects.toBeInstanceOf(SmallModelAdmissionRefusedError);
    expect(a.sends()).toHaveLength(1);
  });
});
