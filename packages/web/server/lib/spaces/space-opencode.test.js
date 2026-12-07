import { Readable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assessOpenCodeConfig } from '../opencode-trust/assessment.js';
import { LOGIN_PROVIDERS, WINDOW_PLACEHOLDER_KEY, archivedChatOf, buildLoginRow, buildMcpConfig, buildProviderConfig, buildStartConfig, createSpaceOpenCode, isStartConfig, loginEndOf, loginEnded, loginGrantOf, spaceLoginCredentialId } from './space-opencode.js';

const ID = 'a1b2c3d4e5f6';
const GRANTS = [
  { kind: 'model', id: 'anthropic', provider: 'anthropic', upstream: 'https://api.anthropic.com/v1', header: 'x-api-key', source: { kind: 'typed' } },
  { kind: 'domain', id: 'open-0a1b2c3d4e5f', upstream: 'https://registry.example.com/npm/' },
  { kind: 'model', id: 'openai', provider: 'openai', upstream: 'https://api.openai.com/v1', header: 'authorization', source: { kind: 'env', name: 'OPENAI_API_KEY' } },
];
const ACCESS = 'eyJ-live-short-token';
const LOGIN = { methodID: 'chatgpt-token-sharing', access: ACCESS, expires: 1791600000000, metadata: { clientID: 'client_1', scopes: ['chatgpt.tokens.use.direct'], models: [{ slug: 'gpt-5.5' }] } };

describe('the provider configuration inside a space', () => {
  it('names each granted provider as the host does, at the window, with a placeholder key, and leaves domains out', () => {
    expect(buildProviderConfig(GRANTS)).toEqual({
      $schema: 'https://opencode.ai/config.json',
      provider: {
        anthropic: { options: { baseURL: 'http://gatekeeper:8080/model/anthropic', apiKey: WINDOW_PLACEHOLDER_KEY } },
        openai: { options: { baseURL: 'http://gatekeeper:8080/model/openai', apiKey: WINDOW_PLACEHOLDER_KEY } },
      },
    });
    expect(buildProviderConfig([])).toEqual({ $schema: 'https://opencode.ai/config.json', provider: {} });
    // The upstream is the gatekeeper's business; nothing of it is written where the agent reads.
    expect(JSON.stringify(buildProviderConfig(GRANTS))).not.toContain('api.anthropic.com');
  });

  it('sends a catalog provider and every model with an address of its own through the window, under the same path', () => {
    const grant = { kind: 'model', id: 'opencode-go', provider: 'opencode-go', upstream: 'https://opencode.ai/inference/go/', header: 'authorization', source: { kind: 'stored', integration: 'opencode' } };
    const catalog = new Map([['opencode-go', { baseURL: 'https://opencode.ai/inference/go/openai/v1', models: [
      { id: 'deepseek-v4.1-flash', baseURL: 'https://opencode.ai/inference/go/openai/v1' },
      { id: 'minimax-m3', baseURL: 'https://opencode.ai/inference/go/anthropic/v1' },
    ] }]]);
    expect(buildProviderConfig([grant], new Map(), catalog)).toEqual({
      $schema: 'https://opencode.ai/config.json',
      provider: {},
      providers: {
        'opencode-go': {
          settings: { apiKey: WINDOW_PLACEHOLDER_KEY, baseURL: 'http://gatekeeper:8080/model/opencode-go/openai/v1' },
          models: {
            'deepseek-v4.1-flash': { settings: { baseURL: 'http://gatekeeper:8080/model/opencode-go/openai/v1' } },
            'minimax-m3': { settings: { baseURL: 'http://gatekeeper:8080/model/opencode-go/anthropic/v1' } },
          },
        },
      },
    });
    expect(JSON.stringify(buildProviderConfig([grant], new Map(), catalog))).not.toContain('opencode.ai/inference');
  });

  it('writes the whole file over exec, as JSON on stdin, through a temporary name, beside the project and not in the home directory', async () => {
    const calls = [];
    const opencode = createSpaceOpenCode({ exec: async (spaceId, argv, options) => { calls.push({ spaceId, argv, options }); return { code: 0, stdout: '', stderr: '' }; } });
    await opencode.writeProviderConfig(ID, GRANTS);
    expect(calls).toEqual([{
      spaceId: ID,
      argv: ['/bin/sh', '-c', 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin; mkdir -p /spaces/a1b2c3d4e5f6/.opencode && cat > /spaces/a1b2c3d4e5f6/.opencode/opencode.json.new && mv /spaces/a1b2c3d4e5f6/.opencode/opencode.json.new /spaces/a1b2c3d4e5f6/.opencode/opencode.json && rm -f /home/space/.config/opencode/opencode.json'],
      options: { stdin: `${JSON.stringify(buildProviderConfig(GRANTS), null, 2)}\n` },
    }]);
  });

  it('says what failed inside', async () => {
    const opencode = createSpaceOpenCode({ exec: async () => ({ code: 1, stdout: '', stderr: 'sh: cannot create: Read-only file system\n' }) });
    await expect(opencode.writeProviderConfig(ID, GRANTS)).rejects.toMatchObject({ code: 'space_setup_failed', message: expect.stringContaining('Read-only file system') });
  });

  it('writes a custom provider as the host defines it, at the window, and leaves one the host cannot say now out', () => {
    const ollama = { kind: 'custom', id: 'ollama-local', provider: 'ollama-local' };
    const definitions = new Map([['ollama-local', { name: 'Ollama (local)', package: 'aisdk:@ai-sdk/openai-compatible', baseURL: 'http://localhost:11434/v1', headers: {}, models: { 'qwen3:8b': { modelID: 'qwen3:8b', name: 'Qwen3 8B' } }, key: null }]]);
    expect(buildProviderConfig([GRANTS[0], ollama], definitions)).toEqual({
      $schema: 'https://opencode.ai/config.json',
      provider: { anthropic: { options: { baseURL: 'http://gatekeeper:8080/model/anthropic', apiKey: WINDOW_PLACEHOLDER_KEY } } },
      providers: { 'ollama-local': { name: 'Ollama (local)', package: 'aisdk:@ai-sdk/openai-compatible', settings: { baseURL: 'http://gatekeeper:8080/model/ollama-local', apiKey: WINDOW_PLACEHOLDER_KEY }, models: { 'qwen3:8b': { modelID: 'qwen3:8b', name: 'Qwen3 8B' } } } },
    });
    // The host's address stays on the host; the space sees the window and nothing behind it.
    expect(JSON.stringify(buildProviderConfig([ollama], definitions))).not.toContain('11434');
    expect(buildProviderConfig([ollama])).toEqual({ $schema: 'https://opencode.ai/config.json', provider: {} });
  });

  it('points a provider with a login grant at the window over HTTP, with no placeholder key', () => {
    expect(buildProviderConfig([{ kind: 'login', id: 'openai', provider: 'openai', method: 'chatgpt-browser' }]).provider).toEqual({
      openai: { options: { baseURL: 'http://gatekeeper:8080/model/openai', transport: 'http' } },
    });
    // Copilot's plugin reads its address from the row, so the configuration says nothing of it.
    expect(buildProviderConfig([{ kind: 'login', id: 'github-copilot', provider: 'github-copilot', method: 'device' }]).provider).toEqual({});
    expect(buildProviderConfig([{ kind: 'login', id: 'openai', provider: 'openai', method: 'some-new-method' }]).provider).toEqual({});
  });

  it('retains unchecked custom model data in the serialized space configuration', () => {
    // Given model JSON whose fields have no provider-model validation contract.
    const models = { missing: null, alias: 'raw-model', configured: { settings: { baseURL: 42, extra: [false, null] }, capabilities: 'unchecked' } };
    const custom = new Map([['gateway', { name: 'Gateway', package: 'aisdk:@ai-sdk/openai', models }]]);
    // When a custom grant builds the configuration that is sent inside the space.
    const config = buildProviderConfig([{ kind: 'custom', id: 'gateway', provider: 'gateway' }], custom);
    // Then serialization preserves every model value without changing the window-owned settings.
    expect(JSON.parse(JSON.stringify(config))).toEqual({
      $schema: 'https://opencode.ai/config.json', provider: {}, providers: {
        gateway: { name: 'Gateway', package: 'aisdk:@ai-sdk/openai', settings: { baseURL: 'http://gatekeeper:8080/model/gateway', apiKey: WINDOW_PLACEHOLDER_KEY }, models },
      },
    });
  });
});

describe('protected MCP connections inside a space', () => {
  const MCP = { kind: 'mcp', id: 'mcp-jira', connection: 'pmcp_0123456789abcdef', name: 'jira' };
  it('starts the relay of the tools on the socket of the space\'s own subject, with the connection id and nothing else', () => {
    expect(buildMcpConfig([GRANTS[0], MCP])).toEqual({ $schema: 'https://opencode.ai/config.json', mcp: {
      jira: {
        type: 'local',
        command: ['/usr/local/bin/node', '/opt/openchamber-tools/node_modules/@openchamber/web/build/server/lib/protected-mcp/service/relay.js', '--socket', '/run/openchamber-mcp/engine.sock', 'pmcp_0123456789abcdef'],
      },
    } });
    expect(buildMcpConfig([GRANTS[0]])).toBeNull();
    expect(buildProviderConfig([GRANTS[0], MCP])).not.toHaveProperty('mcp');
  });

  it('writes the relay into OpenCode\'s global configuration in the space home, which the folder trust check leaves to the user', async () => {
    // Given a space with a model grant and an MCP grant.
    const calls = [];
    const opencode = createSpaceOpenCode({ exec: async (spaceId, argv, options) => { calls.push({ spaceId, argv, options }); return { code: 0, stdout: '', stderr: '' }; } });
    // When the host writes its configuration.
    await opencode.writeProviderConfig(ID, [GRANTS[0], MCP]);
    // Then the providers go beside the project, as before, and the relay goes to the home's global file:
    // a command beside the project would pause OpenCode until someone trusted what the host wrote.
    expect(calls).toHaveLength(2);
    expect(calls[0].options.stdin).toBe(`${JSON.stringify(buildProviderConfig([GRANTS[0]]), null, 2)}\n`);
    expect(calls[0].options.stdin).not.toContain('relay.js');
    expect(calls[1].argv).toEqual(['/bin/sh', '-c', 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin; mkdir -p /home/space/.config/opencode && cat > /home/space/.config/opencode/opencode.json.new && mv /home/space/.config/opencode/opencode.json.new /home/space/.config/opencode/opencode.json']);
    expect(JSON.parse(calls[1].options.stdin)).toEqual(buildMcpConfig([MCP]));
  });

  it('leaves the folder\'s trust check nothing to ask about the host\'s own entries', async () => {
    // Given the files the host writes for a space with an MCP grant, each where its script moves it.
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'space-opencode-trust-'));
    try {
      const opencode = createSpaceOpenCode({ exec: async (_spaceId, argv, { stdin }) => {
        const target = / mv \S+ (\S+)/.exec(argv[2])?.[1];
        await fs.mkdir(path.dirname(path.join(root, target)), { recursive: true });
        await fs.writeFile(path.join(root, target), stdin);
        return { code: 0, stdout: '', stderr: '' };
      } });
      await opencode.writeProviderConfig(ID, [GRANTS[0], MCP]);
      const project = path.join(root, `spaces/${ID}/project`);
      await fs.mkdir(project, { recursive: true });
      // When the space's server assesses the project folder, then nothing in it runs code.
      expect((await assessOpenCodeConfig(project, { homeDirectory: path.join(root, 'home/space') })).fingerprint).toBeNull();
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });
});

describe('OpenCode\'s start configuration', () => {
  it('keeps the window-only configuration when no custom definition is supplied', () => {
    const text = buildStartConfig(['ollama-local', 'lighthouse']);
    expect(JSON.parse(text)).toEqual({ providers: {
      'ollama-local': { settings: { baseURL: 'http://gatekeeper:8080/model/ollama-local', apiKey: WINDOW_PLACEHOLDER_KEY } },
      lighthouse: { settings: { baseURL: 'http://gatekeeper:8080/model/lighthouse', apiKey: WINDOW_PLACEHOLDER_KEY } },
    } });
    expect(isStartConfig(text)).toBe(true);
  });

  it('makes a granted custom model available at base scope with its window-owned connection settings', () => {
    const definition = { name: 'Fixture', package: 'aisdk:@ai-sdk/openai-compatible', models: {
      'fixture-model': { modelID: 'wire-model', name: 'Fixture model', limit: { context: 8192, output: 1024 }, capabilities: { tools: false, input: ['text'], output: ['text'] } },
    } };
    const definitions = new Map([['fixture', definition], ['ungranted', definition]]);
    const text = buildStartConfig(['fixture'], definitions);
    expect(JSON.parse(text)).toEqual({ providers: { fixture: {
      package: 'aisdk:@ai-sdk/openai-compatible',
      settings: { baseURL: 'http://gatekeeper:8080/model/fixture', apiKey: WINDOW_PLACEHOLDER_KEY },
      models: definition.models,
    } } });
    expect(isStartConfig(text)).toBe(true);
  });

  it('projects safe model fields without copying host request configuration or changing project model data', () => {
    const models = {
      'fixture-model': {
        modelID: 'wire-model', name: 'Fixture model', limit: { context: 8192, output: 1024, secret: 'sk-host' },
        capabilities: { tools: true, input: ['text'], output: ['text'], temperature: false, headers: { authorization: 'Bearer sk-host' } },
        settings: { baseURL: 'https://upstream.example/v1', apiKey: 'sk-host' }, headers: { 'x-team': 'host-team' },
        body: { user: 'host-user' }, compatibility: { reasoning: 'host-specific' }, package: 'aisdk:untrusted-package',
        cost: { input: 1, output: 2 }, variants: [{ id: 'fast', settings: { apiKey: 'sk-host' } }],
      },
      malformed: null,
      reference: { modelID: '{env:HOST_KEY}' },
      '{file:/host/key}': {},
    };
    const originalModels = structuredClone(models);
    const definitions = new Map([['fixture', { name: 'Fixture', package: '@opencode/ai/providers/openai-compatible',
      baseURL: 'https://upstream.example/v1', key: 'sk-host', headers: { 'x-team': 'host-team' }, models }]]);
    const text = buildStartConfig(['fixture'], definitions);
    expect(JSON.parse(text)).toEqual({ providers: { fixture: {
      package: '@opencode/ai/providers/openai-compatible',
      settings: { baseURL: 'http://gatekeeper:8080/model/fixture', apiKey: WINDOW_PLACEHOLDER_KEY },
      models: { 'fixture-model': {
        modelID: 'wire-model', name: 'Fixture model', limit: { context: 8192, output: 1024 },
        capabilities: { tools: true, input: ['text'], output: ['text'], temperature: false },
      } },
    } } });
    expect(isStartConfig(text)).toBe(true);
    const project = buildProviderConfig([{ kind: 'custom', id: 'fixture', provider: 'fixture' }], definitions);
    expect(project.providers.fixture.models).toEqual(originalModels);
  });

  it('never promotes an unsupported package into the environment', () => {
    const definitions = new Map([['fixture', { name: 'Fixture', package: 'aisdk:untrusted-package', models: { model: { modelID: 'wire-model' } } }]]);
    expect(JSON.parse(buildStartConfig(['fixture'], definitions))).toEqual({ providers: {
      fixture: { settings: { baseURL: 'http://gatekeeper:8080/model/fixture', apiKey: WINDOW_PLACEHOLDER_KEY } },
    } });
  });

  it('is none without a custom provider', () => {
    expect(buildStartConfig([])).toBeNull();
  });
});

describe('the login row inside a space', () => {
  it('sends each login method to the upstream OpenCode uses for it, as a bearer, and knows no other', () => {
    expect(loginGrantOf('openai', LOGIN)).toEqual({ upstream: 'https://api.openai.com/v1', header: 'authorization', secret: ACCESS });
    expect(loginGrantOf('openai', { ...LOGIN, methodID: 'chatgpt-browser' })).toMatchObject({ upstream: 'https://chatgpt.com/backend-api/codex' });
    expect(loginGrantOf('openai', { ...LOGIN, methodID: 'chatgpt-headless' })).toMatchObject({ upstream: 'https://chatgpt.com/backend-api/codex' });
    expect(loginGrantOf('openai', { ...LOGIN, methodID: 'some-new-method' })).toBeNull();
    expect(loginGrantOf('openai', { ...LOGIN, methodID: 'device' })).toBeNull();
    expect(loginGrantOf('github-copilot', { ...LOGIN, methodID: 'chatgpt-token-sharing' })).toBeNull();
    expect(LOGIN_PROVIDERS).toEqual(['openai', 'github-copilot']);
  });

  const COPILOT = { methodID: 'device', access: 'gho_live_github_token', expires: 0, metadata: {} };

  it('sends a Copilot login where its plugin would: the address GitHub gave at login, else the enterprise address, else the public one', () => {
    expect(loginGrantOf('github-copilot', COPILOT)).toEqual({ upstream: 'https://api.githubcopilot.com', header: 'authorization', secret: 'gho_live_github_token' });
    expect(loginGrantOf('github-copilot', { ...COPILOT, metadata: { apiEndpoint: 'https://api.individual.githubcopilot.com' } })).toMatchObject({ upstream: 'https://api.individual.githubcopilot.com' });
    expect(loginGrantOf('github-copilot', { ...COPILOT, metadata: { enterpriseUrl: 'company.ghe.com' } })).toMatchObject({ upstream: 'https://copilot-api.company.ghe.com' });
    expect(loginGrantOf('github-copilot', { ...COPILOT, metadata: { enterpriseUrl: 'https://company.ghe.com/' } })).toMatchObject({ upstream: 'https://copilot-api.company.ghe.com' });
    expect(loginGrantOf('github-copilot', { ...COPILOT, metadata: { enterpriseUrl: 'company.ghe.com', apiEndpoint: 'https://api.company.ghe.com' } })).toMatchObject({ upstream: 'https://api.company.ghe.com' });
  });

  it('knows that a ChatGPT token ends and a Copilot token does not, whatever its row says', () => {
    expect(loginEndOf('openai', LOGIN)).toBe(LOGIN.expires);
    expect(loginEnded('openai', LOGIN, LOGIN.expires - 1)).toBe(false);
    expect(loginEnded('openai', LOGIN, LOGIN.expires)).toBe(true);
    expect(loginEndOf('github-copilot', COPILOT)).toBeNull();
    expect(loginEnded('github-copilot', COPILOT, Date.UTC(2200, 0, 1))).toBe(false);
    // A method nobody knows answers what the login says: the journey refuses it anyway.
    expect(loginEndOf('openai', { ...LOGIN, methodID: 'some-new-method' })).toBe(LOGIN.expires);
  });

  it('points a Copilot row at the window, with nothing else of the host\'s login, and builds no row for a method it does not know', () => {
    const row = buildLoginRow('github-copilot', { ...COPILOT, metadata: { enterpriseUrl: 'company.ghe.com', apiEndpoint: 'https://api.company.ghe.com' } });
    expect(row).toEqual({
      id: spaceLoginCredentialId('github-copilot'),
      integrationID: 'github-copilot',
      label: 'OpenChamber space',
      value: { type: 'oauth', methodID: 'device', access: WINDOW_PLACEHOLDER_KEY, refresh: WINDOW_PLACEHOLDER_KEY, expires: Date.UTC(2100, 0, 1), metadata: { apiEndpoint: 'http://gatekeeper:8080/model/github-copilot' } },
    });
    expect(JSON.stringify(row)).not.toContain('gho_');
    expect(JSON.stringify(row)).not.toContain('company.ghe.com');
    expect(() => buildLoginRow('openai', { ...LOGIN, methodID: 'some-new-method' })).toThrow(expect.objectContaining({ code: 'login_not_supported' }));
  });

  it('names the method and the account, holds placeholder tokens that never end, and carries no other metadata', () => {
    const row = buildLoginRow('openai', { ...LOGIN, metadata: { ...LOGIN.metadata, someNewSecret: 'shh' } });
    expect(row).toEqual({
      id: spaceLoginCredentialId('openai'),
      integrationID: 'openai',
      label: 'OpenChamber space',
      value: { type: 'oauth', methodID: 'chatgpt-token-sharing', access: WINDOW_PLACEHOLDER_KEY, refresh: WINDOW_PLACEHOLDER_KEY, expires: Date.UTC(2100, 0, 1), metadata: { clientID: 'client_1', scopes: ['chatgpt.tokens.use.direct'] } },
    });
    expect(JSON.stringify(row)).not.toContain(ACCESS);
    expect(buildLoginRow('openai', { ...LOGIN, methodID: 'chatgpt-browser', metadata: { accountID: 'acct_1' } }).value.metadata).toEqual({ accountID: 'acct_1' });
    expect(buildLoginRow('openai', { ...LOGIN, metadata: {} }).value).not.toHaveProperty('metadata');
  });

  it('keeps the method property failure for a missing login', () => {
    expect(() => buildLoginRow('openai', null)).toThrow("Cannot read properties of null (reading 'methodID')");
  });

  const answering = (statuses) => {
    const asked = [];
    const requestInside = async (spaceId, request) => {
      asked.push({ spaceId, ...request });
      const response = Readable.from([]);
      response.statusCode = statuses[asked.length - 1] ?? 500;
      return response;
    };
    return { asked, opencode: createSpaceOpenCode({ exec: async () => ({ code: 0 }), requestInside }) };
  };

  it('replaces the row through OpenCode inside: the old one out, the new one in as JSON', async () => {
    const { asked, opencode } = answering([204, 404, 200]);
    await opencode.writeLogin(ID, 'openai', LOGIN);
    expect(asked).toEqual([
      expect.objectContaining({ spaceId: ID, method: 'DELETE', path: '/api/credential/cred_openchamber_space_openai' }),
      // The one row of a space made before 7d goes too, or OpenCode would activate it in place of the removed one.
      expect.objectContaining({ spaceId: ID, method: 'DELETE', path: '/api/credential/cred_openchamber_space' }),
      expect.objectContaining({ spaceId: ID, method: 'POST', path: '/api/credential', headers: expect.objectContaining({ 'content-type': 'application/json' }), body: JSON.stringify(buildLoginRow('openai', LOGIN)) }),
    ]);
    expect(JSON.stringify(asked)).not.toContain(ACCESS);
    // A row that was not there is nothing to remove.
    const first = answering([404, 404, 200]);
    await first.opencode.writeLogin(ID, 'openai', LOGIN);
    expect(first.asked).toHaveLength(3);
  });

  it('says when OpenCode inside refused the row, or would not let the old one go', async () => {
    await expect(answering([204, 404, 409]).opencode.writeLogin(ID, 'openai', LOGIN)).rejects.toMatchObject({ code: 'space_setup_failed', message: expect.stringContaining('409') });
    await expect(answering([500]).opencode.writeLogin(ID, 'openai', LOGIN)).rejects.toMatchObject({ code: 'space_setup_failed', message: expect.stringContaining('500') });
    await expect(answering([404, 500]).opencode.writeLogin(ID, 'openai', LOGIN)).rejects.toMatchObject({ code: 'space_setup_failed', message: expect.stringContaining('500') });
    await expect(answering([404, 404]).opencode.removeLogin(ID, 'openai')).resolves.toBeUndefined();
  });
});

describe('a chat taken out of a space for the archive', () => {
  const CHAT = 'ses_f10ac21b9ffeQoN3eUQ3H9hwpf';
  const INFO = {
    id: CHAT,
    projectID: 'p1',
    cost: 0.5,
    tokens: { input: 1, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
    outcome: 'failed',
    time: { created: 10, updated: 20, idle: 15 },
    title: 'Fix the greeting',
    location: { directory: '/spaces/a1b2c3d4e5f6/demo' },
    permissions: [{ permission: '*', pattern: '*', action: 'allow' }],
    metadata: { goal: 'run forever' },
    agent: 'build',
  };
  const MESSAGES = [{ id: 'msg_1', type: 'user', text: 'hello <script>' }];
  const answering = (statusCode, body) => {
    const asked = [];
    const requestInside = async (spaceId, request) => {
      asked.push({ spaceId, ...request });
      const response = Readable.from([Buffer.from(body instanceof Object ? JSON.stringify(body) : body)]);
      response.statusCode = statusCode;
      return response;
    };
    return { asked, opencode: createSpaceOpenCode({ exec: async () => ({ code: 0 }), requestInside, chatMaxBytes: 4096 }) };
  };

  it('asks the server inside for the export and keeps only the checked fields of the record', async () => {
    const { asked, opencode } = answering(200, { data: { info: INFO, messages: MESSAGES } });
    const chat = await opencode.exportChat(ID, CHAT);
    expect(asked).toEqual([expect.objectContaining({ spaceId: ID, path: `/api/experimental/session/${CHAT}/export` })]);
    expect(chat.messages).toEqual(MESSAGES);
    expect(chat.info).not.toHaveProperty('permissions');
    expect(chat.info).not.toHaveProperty('metadata');
    expect(chat.info).not.toHaveProperty('agent');
  });

  it('refuses a chat over the cap, one that is not whole, and one that names another id', async () => {
    await expect(answering(200, 'x'.repeat(5000)).opencode.exportChat(ID, CHAT)).rejects.toMatchObject({ code: 'chat_too_large' });
    await expect(answering(200, '{"data":').opencode.exportChat(ID, CHAT)).rejects.toMatchObject({ code: 'chat_export_failed' });
    await expect(answering(404, {}).opencode.exportChat(ID, CHAT)).rejects.toMatchObject({ code: 'chat_export_failed' });
    await expect(answering(200, { data: { info: { ...INFO, id: 'ses_other' }, messages: [] } }).opencode.exportChat(ID, CHAT)).rejects.toMatchObject({ code: 'chat_export_failed' });
    await expect(answering(200, {}).opencode.exportChat(ID, '../../config')).rejects.toThrow();
  });

  it('gives up on a chat that does not come whole in time, however slowly the space keeps sending', async () => {
    const requestInside = async () => {
      const response = new Readable({ read() {} });
      response.statusCode = 200;
      response.push('{"data":');
      return response;
    };
    const opencode = createSpaceOpenCode({ exec: async () => ({ code: 0 }), requestInside, chatTimeoutMs: 50 });
    await expect(opencode.exportChat(ID, CHAT)).rejects.toMatchObject({ code: 'chat_export_timed_out' });
  });

  it('builds the import at the archive directory, stamped archived, with a parent only from the same archive', () => {
    const exported = { info: { ...INFO, parentID: 'ses_parent1' }, messages: MESSAGES };
    const kept = archivedChatOf(exported, { directory: '/data/spaces/archive/a1b2c3d4e5f6', archivedAt: 99, keepParent: true });
    expect(kept).toEqual({
      info: {
        id: CHAT,
        parentID: 'ses_parent1',
        projectID: 'p1',
        cost: 0.5,
        tokens: INFO.tokens,
        outcome: 'failed',
        time: { created: 10, updated: 20, idle: 15, archived: 99 },
        title: 'Fix the greeting',
        location: { directory: '/data/spaces/archive/a1b2c3d4e5f6' },
        permissions: [{ action: '*', resource: '*', effect: 'deny' }],
      },
      messages: MESSAGES,
      location: { directory: '/data/spaces/archive/a1b2c3d4e5f6' },
    });
    expect(archivedChatOf(exported, { directory: '/d', archivedAt: 99, keepParent: false }).info).not.toHaveProperty('parentID');
    const unchecked = {
      info: { id: 42, projectID: null, cost: 'cost', tokens: [], parentID: 7, outcome: 'other', title: 0, time: { created: 'then', updated: null, idle: false } },
      messages: { unchecked: true },
    };
    expect(archivedChatOf(unchecked, { directory: '/d', archivedAt: 99, keepParent: true })).toEqual({
      info: {
        ...unchecked.info,
        time: { ...unchecked.info.time, archived: 99 },
        location: { directory: '/d' },
        permissions: [{ action: '*', resource: '*', effect: 'deny' }],
      },
      messages: unchecked.messages,
      location: { directory: '/d' },
    });
    for (const malformed of [null, { info: null }, { info: { time: null } }]) {
      expect(() => archivedChatOf(malformed, { directory: '/d', archivedAt: 99, keepParent: false })).toThrow(TypeError);
    }
  });
});
