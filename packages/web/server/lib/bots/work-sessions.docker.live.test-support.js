import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import express from 'express';
import { OpenCode } from '@opencode/client';
import { expect } from 'vitest';
import { createGlobalMessageStreamHub } from '../event-stream/global-hub.js';
import { createOpenCodeWatcherRuntime } from '../opencode/watcher.js';
import { createLiveDockerPlace } from '../spaces/places/docker-live-support.js';
import { SPACE_BASE_IMAGE } from '../spaces/places/docker.js';
import { LABEL_MARKER, LABEL_OWNER, ROLE_OUTER_NETWORK, spaceResourceName } from '../spaces/labels.js';
import { runCommand } from '../spaces/run-command.js';
import { packLocalTools } from '../spaces/tools-pack.js';
import { createPackedToolsSource, readHostToolVersions } from '../spaces/tools.js';
import { createSpacesHost } from '../spaces/host.js';
import { createHostProviders } from '../spaces/host-providers.js';
import { botSpaceFetch } from './isolated-transport.js';
import { createLiveBotHost } from './work-sessions.docker.live.host.test-support.js';
import { calculatorArtifactTool, calculatorHtml } from './work-sessions.docker.live.artifact.test-support.js';
import { createNativeBotTransferSourceResolver } from './native-transfer-source.js';
import { botDefinitionSchema } from './config.js';
import { createOpenChamberSessionService } from '../openchamber-sessions/routes.js';
import { createOpenChamberControlService } from '../openchamber-control/service.js';
import { createDispatchResultsRuntime } from '../dispatch-results/runtime.js';
import { calculatorRegression, calculatorFix, checkpointTool } from './work-sessions.docker.live.checkpoint.test-support.js';

// The provider is the only wire stand-in on the inference path. It streams normal
// Chat Completions, including native tools, to the real OpenCode in the Space.
const PROVIDER_PROGRAM = `
const http = require('node:http');
const crypto = require('node:crypto');
http.createServer((req, res) => {
  let raw = '';
  req.on('data', chunk => { raw += chunk; });
  req.on('end', () => {
    const body = JSON.parse(raw);
    const messages = JSON.stringify(body.messages);
    const lastUser = body.messages.filter(message => message.role === 'user').at(-1);
    const prompt = JSON.stringify(lastUser?.content);
    console.log('inference ' + JSON.stringify({
      path: req.url, model: body.model, messages: body.messages,
      tools: (body.tools || []).map(tool => tool.function.name),
      authorization: crypto.createHash('sha256').update(req.headers.authorization || '').digest('hex'),
    }));
    let tool;
    if (prompt.includes('LIVE_BOT_PAGE') && !messages.includes('call_fixture_page')) {
      tool = {id: 'call_fixture_page', type: 'function', function: {name: 'openchamber_render',
        arguments: JSON.stringify({action: 'render.page', parameters: {
          title: 'Synthetic choice', ui: 'root = Text("Approve the synthetic label")', awaitAnswer: true}})}};
    }
    if (prompt.includes('LIVE_BOT_AUXILIARY') && !messages.includes('call_fixture_aux')) {
      tool = {id: 'call_fixture_aux', type: 'function', function: {name: 'openchamber',
        arguments: JSON.stringify({action: 'session.create', parameters: {
          prompt: 'LIVE_BOT_CHILD', title: 'Synthetic auxiliary', ownWork: true}})}};
    }
    if (prompt.includes('LIVE_BOT_EDIT') && !messages.includes('call_fixture_edit')) {
      const name = messages.includes('call_fixture_read') ? 'write' : 'read';
      const offered = body.tools.find(tool => tool.function.name === name).function;
      const pathField = Object.keys(offered.parameters.properties).find(key => /path/i.test(key));
      tool = {id: name === 'read' ? 'call_fixture_read' : 'call_fixture_edit', type: 'function', function: {name,
        arguments: JSON.stringify({[pathField]: 'README.md',
          ...(name === 'write' ? {content: 'Synthetic Bot correction.\\n'} : {})})}};
    }
    tool = (${checkpointTool.toString()})(body, ${JSON.stringify(calculatorRegression)}, ${JSON.stringify(calculatorFix)}) || tool;
    tool = (${calculatorArtifactTool.toString()})(body, ${JSON.stringify(calculatorHtml)}) || tool;
    const content = prompt.includes('LIVE_BOT_CHILD') ? 'LIVE_BOT_CHILD_OK' : 'LIVE_BOT_INFERENCE_OK';
    const delta = tool ? {role: 'assistant', tool_calls: [{index: 0, ...tool}]} : {role: 'assistant', content};
    res.writeHead(200, {'content-type': 'text/event-stream'});
    const base = {id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 1, model: body.model};
    res.write('data: ' + JSON.stringify({...base, choices: [{index: 0, delta, finish_reason: null}]}) + '\\n\\n');
    res.write('data: ' + JSON.stringify({...base, choices: [{index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop'}],
      usage: {prompt_tokens: 10, completion_tokens: 5, total_tokens: 15}}) + '\\n\\n');
    res.end('data: [DONE]\\n\\n');
  });
}).listen(9000, '0.0.0.0', () => console.log('provider ready'));
`;

export async function createLiveWorkFixture(root, cleanups, archive = null) {
  const tarballs = await packLocalTools({ runCommand, outputDirectory: root });
  const toolsSource = createPackedToolsSource({ ...tarballs, openCodeVersion: readHostToolVersions().openCodeVersion });
  const live = createLiveDockerPlace({ toolsSource });
  cleanups.push(() => live.dispose());
  const project = path.join(root, 'project');
  await fs.mkdir(project);
  const git = async (...args) => {
    const result = await runCommand('git', ['-C', project, ...args], {
      env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: root, GIT_MASTER: '1', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    });
    expect(result.code, result.stderr).toBe(0);
  };
  await git('init', '-q', '--initial-branch=main');
  await fs.writeFile(path.join(project, 'README.md'), 'Synthetic Bot project.\n');
  await fs.writeFile(path.join(project, 'value.js'), 'export const value = 1;\n');
  await fs.writeFile(path.join(project, 'value.test.js'), "import assert from 'node:assert/strict';\nimport { value } from './value.js';\nassert.equal(value, 1);\n");
  await fs.writeFile(path.join(project, 'package.json'), '{"type":"module"}\n');
  await git('add', 'README.md', 'value.js', 'value.test.js', 'package.json');
  await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
  await fs.writeFile(path.join(project, 'README.md'), 'Synthetic staged primary work.\n');
  await git('add', 'README.md');
  await fs.writeFile(path.join(project, 'README.md'), 'Synthetic unstaged primary work.\n');
  const primary = { file: await fs.readFile(path.join(project, 'README.md')),
    index: await fs.readFile(path.join(project, '.git/index')) };
  const projects = [{ id: 'fixture-project', path: project }];
  const key = `fixture-${live.owner}`;
  const definition = { name: 'Fixture', package: '@opencode/ai/providers/openai-compatible', env: ['BOT_FIXTURE_KEY'],
    settings: { baseURL: 'http://upstream:9000/v1' },
    models: { 'fixture-model': { modelID: 'fixture-model', name: 'Fixture model', limit: { context: 32000, output: 4096 } } } };
  const spaces = createSpacesHost({ archive,
    dataDir: root, place: live.place, readHostSecret: async () => undefined,
    resolveNativeTransferSource: createNativeBotTransferSourceResolver({
      dataDir: root, readSettings: async () => ({ projects }),
    }),
    listProjectDirectories: async () => [project],
    hostProviders: createHostProviders({ hostEnvironment: { BOT_FIXTURE_KEY: key },
      readStoredKey: async () => null,
      readLayers: () => ({ projectConfig: { providers: { fixture: definition } } }),
    }),
    readHostLogin: async () => null, readHostCatalog: async () => [],
    logger: { warn: (message) => process.stderr.write(String(message) + '\n') },
  });
  cleanups.push(() => spaces.close());
  const upstreamName = `openchamber-test-bot-provider-${live.owner}`;
  const docker = async (args) => {
    const host = process.env.OPENCHAMBER_TEST_DOCKER_HOST;
    const result = await runCommand('docker', [...(host ? ['--host', host] : []), ...args], { timeoutMs: 120_000 });
    expect(result.code, result.stderr).toBe(0);
    return result.stdout;
  };
  let spaceId;
  const journey = { ...spaces.journey, createBotSpace: async (...args) => {
    const space = await spaces.journey.createBotSpace(...args);
    spaceId = space.id;
    await docker(['run', '--detach', '--name', upstreamName,
      '--label', `${LABEL_MARKER}=true`, '--label', `${LABEL_OWNER}=${live.owner}`,
      '--network', spaceResourceName(space.id, ROLE_OUTER_NETWORK), '--network-alias', 'upstream',
      SPACE_BASE_IMAGE, 'node', '-e', PROVIDER_PROGRAM]);
    await expect.poll(() => docker(['logs', upstreamName]), { timeout: 10_000 }).toContain('provider ready');
    return space;
  } };
  // The owner-side main chat does not infer. Its controlled HTTP peer lets the
  // real main/work owners retain their normal admission and result contracts.
  const records = new Map();
  const deliveries = [];
  const ownerRequests = [];
  const app = express();
  app.use((req, _res, next) => { ownerRequests.push({ method: req.method, path: req.path }); next(); });
  app.use(express.json());
  app.get('/api/event', (_req, res) => { res.setHeader('content-type', 'text/event-stream'); res.flushHeaders(); });
  app.get('/api/session/active', (_req, res) => res.json({ data: {} }));
  app.get('/api/model', (_req, res) => res.json({ data: [{ providerID: 'fixture', id: 'fixture-model', modelID: 'fixture-model', variants: [] }] }));
  app.get('/api/agent', (_req, res) => res.json({ data: [{ id: 'build', name: 'Build', mode: 'primary' }] }));
  app.get('/api/config', (_req, res) => res.json({ data: [] }));
  app.post('/api/session', (req, res) => {
    const record = { ...req.body, time: { created: 1, updated: 1 } };
    records.set(record.id, record);
    res.json({ data: record });
  });
  app.get('/api/session/:id', (req, res) => res.json({ data: records.get(req.params.id) }));
  app.patch('/api/session/:id', (req, res) => { Object.assign(records.get(req.params.id), req.body); res.status(204).end(); });
  app.get('/api/session/:id/message', (_req, res) => res.json({ data: [], cursor: {} }));
  app.post('/api/session/:id/synthetic', (req, res) => { deliveries.push(req.body); res.json({ data: { id: req.body.id } }); });
  const server = await new Promise((resolve) => { const listening = app.listen(0, 'localhost', () => resolve(listening)); });
  cleanups.push(() => new Promise((resolve, reject) => {
    server.closeAllConnections();
    server.close((error) => error ? reject(error) : resolve());
  }));
  const baseUrl = `http://localhost:${server.address().port}`;
  const common = {
    dataDir: root, buildOpenCodeUrl: (route) => baseUrl + route, getOpenCodeAuthHeaders: () => ({}),
    readSettingsFromDiskMigrated: async () => ({ projects, defaultModel: 'fixture/fixture-model', defaultAgent: 'build' }),
    sanitizeProjects: (value) => value,
  };
  const sessionService = createOpenChamberSessionService({ ...common,
    validateDirectoryPath: async (directory) => ({ ok: true, directory }),
    resolveWorktreeTopLevel: async (directory) => ({ root: directory, prefix: '' }),
    getWorktreeBootstrapStatus: async () => ({ status: 'ready', phase: 'setup-ready' }),
  });
  const capability = { available: true };
  const failures = [];
  const bot = botDefinitionSchema.parse({ id: 'fixture-bot', name: 'Live fixture Bot', mission: 'Maintain the synthetic project.',
    proof: { command: '/usr/local/bin/node', args: ['--test', '{files}'] },
    artifacts: [{ id: 'result', label: 'Calculator result' }],
    isolated: true, projects: { 'fixture-project': 'pr' }, space: { grants: [{ kind: 'custom', provider: 'fixture' }] } });
  const artifactTransfers = [];
  const requestInside = spaces.dispatcher.requestInside;
  spaces.dispatcher.requestInside = async (spaceId, request) => {
    const response = await requestInside(spaceId, request);
    if (request.path.includes('/artifacts/native/')) artifactTransfers.push({
      spaceId, path: request.path, status: response.statusCode,
    });
    return response;
  };
  const { host: botsHost, chats } = await createLiveBotHost({ common, projects, bot, sessionService, failures,
    clientFor: (directory) => OpenCode.make({ baseUrl, headers: { 'x-opencode-directory': encodeURIComponent(directory) } }),
    getSpacesHost: () => ({ ...spaces, journey: { ...journey,
      snapshotNativeCheckpoint: capability.available ? journey.snapshotNativeCheckpoint : undefined } }),
  }, cleanups);
  const hub = createGlobalMessageStreamHub(common);
  cleanups.push(() => hub.stop());
  const results = createDispatchResultsRuntime({ ...common, globalEventHub: hub,
    resolveSessionBackend: (id) => chats.work.dispatchBackend(id),
    beforeWake: (id) => botsHost.assertSessionInference(id),
  });
  cleanups.push(async () => { results.stop(); await results.flush(); });
  const service = createOpenChamberControlService({ ...common, sessionService, scheduledTaskService: {},
    dispatchResults: results, admitBotControl: botsHost.admitControl,
    answerPlacedPage: botsHost.answerPlacedPage,
  });
  const callbacks = new Set();
  let acceptingCallbacks = true;
  const trackCallback = (work) => {
    const tracked = Promise.resolve(work)
      .catch((error) => { failures.push(String(error)); })
      .finally(() => callbacks.delete(tracked));
    callbacks.add(tracked);
  };
  const watcher = createOpenCodeWatcherRuntime({ ...common, globalEventHub: hub,
    waitForOpenCodePort: async () => {},
    onPayload: (payload, source) => {
      if (!acceptingCallbacks || !source.spaceId) return;
      trackCallback(results.processPayload(payload, source.spaceId));
      trackCallback(botsHost.processPayload(payload, { spaceId: source.spaceId }));
      if (payload.type === 'session.updated' && payload.properties.info.metadata?.openchamber?.botWorkPending) {
        const id = payload.properties.info.id;
        trackCallback(botsHost.pullWorkDelegation(source.spaceId, id, ({ sessionId, callId, parameters }) =>
          service.execute('session.create', parameters, undefined, {
            callerSessionId: sessionId, contextSessionId: sessionId, contextCallId: callId,
          })));
      }
    },
  });
  cleanups.push(async () => {
    acceptingCallbacks = false;
    watcher.stop();
    await Promise.all(callbacks);
    expect(failures).toEqual([]);
  });
  await watcher.start();
  await spaces.startEvents(hub);
  return {
    chats, botsHost, service, spaces, project, primary, deliveries, failures, capability, artifactTransfers, ownerRequests,
    get spaceId() { return spaceId; }, removeProvider: () => docker(['rm', '--force', upstreamName]),
    authorizationHash: createHash('sha256').update(`Bearer ${key}`).digest('hex'),
    inside: async (route) => {
      const response = await botSpaceFetch(spaces, spaceId)(`http://space.invalid${route}`);
      expect(response.status).toBe(200);
      return response.json();
    },
    seen: async () => (await docker(['logs', upstreamName])).split('\n').filter((line) => line.startsWith('inference ')).map((line) => JSON.parse(line.slice(10))),
  };
}
