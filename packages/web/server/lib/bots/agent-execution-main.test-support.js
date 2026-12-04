import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { afterEach, vi } from 'vitest';
import { fixture as executionFixture, serve, cleanups } from '../agent-server/bot-service-main.test-support.js';
import { createAgentToolRuntime } from '../agent-tool/runtime.js';
import { createOwnerBotMainSessions } from './owner-main-sessions.js';
import { createWorkFixture } from './work-sessions.test-support.js';
import { createOpenChamberControlService } from '../openchamber-control/service.js';
import { createBotMainCreateCallbacks } from './agent-execution-main.js';

afterEach(() => vi.unstubAllEnvs());

/** Generated tool -> authenticated callback -> actual agent execution service. */
export async function createMainCallbackFixture({ configuredChats = true } = {}) {
  const hint = Promise.withResolvers();
  const hints = [];
  const f = await executionFixture({ configureExecution: ({ root, sessions }) => {
    const options = {
    updateMetadata: async (sessionId, patch) => {
      const record = sessions.get(sessionId);
      record.metadata = { ...record.metadata,
        openchamber: { ...record.metadata.openchamber, ...patch.openchamber } };
      hints.push({ sessionId, patch });
      hint.resolve(hints.at(-1));
    },
    };
    if (configuredChats) options.chatsDir = path.join(root, 'configured-chats');
    return options;
  } });
  const ordinary = await createWorkFixture({ separated: true });
  cleanups.push(() => ordinary.close());
  const owner = createOwnerBotMainSessions({ dataDir: path.join(f.root, 'owner'), upstream: f.upstream,
    readBot: async (id) => id === f.bot.id ? f.bot : null,
    listProjects: async () => [f.project], select: async () => f.request.capture.selection, now: () => 100,
  });
  const main = await owner.ensure(f.bot.id);
  const ordinaryCaller = await ordinary.sessionService.create({ projectId: 'alpha', model: 'test/model', title: 'Ordinary caller' });
  let port = null;
  let ordinaryCalls = 0;
  const directoryResolver = createOpenChamberControlService({
    readSettingsFromDiskMigrated: async () => ({ projects: [f.project] }), sanitizeProjects: (projects) => projects,
    buildOpenCodeUrl: (route) => new URL(route, f.nativeOrigin), getOpenCodeAuthHeaders: () => ({}),
    sessionService: ordinary.sessionService,
  });
  const callbacks = createBotMainCreateCallbacks(() => f.execution, {
    create: (input, directory, options) => {
      ordinaryCalls++;
      return ordinary.service.execute('session.create', input, directory, options);
    },
    resolveSessionDirectory: directoryResolver.resolveSessionDirectory,
  });
  const runtime = createAgentToolRuntime({
    crypto, fsPromises: fs, path, instanceDir: path.join(f.root, 'managed'), getActivePort: () => port,
    resolveSessionDirectory: callbacks.resolveSessionDirectory,
    executeAction: (action, input, directory, options) => {
      if (action !== 'session.create') throw new Error('This fixture only invokes native creation');
      return callbacks.create(input, directory, options);
    },
  });
  const app = express();
  runtime.registerRoutes(app, express);
  const callback = await serve(app); port = Number(new URL(callback.origin).port);
  const pluginDirectory = await runtime.materializePlugin({ includeControl: true, includeWeb: false, includeMemory: false });
  const env = runtime.createChildEnv();
  vi.stubEnv('OPENCHAMBER_AGENT_TOOL_URL', env.OPENCHAMBER_AGENT_TOOL_URL);
  vi.stubEnv('OPENCHAMBER_AGENT_TOOL_TOKEN', env.OPENCHAMBER_AGENT_TOOL_TOKEN);
  const plugin = await import(pathToFileURL(path.join(pluginDirectory, 'index.js')).href);
  const tools = {};
  const pluginCleanup = await plugin.default.setup({
    location: { directory: f.project.path },
    agent: { transform: async (edit) => edit({ list: () => [], update: () => {} }) },
    tool: { list: async () => [], transform: async (edit) => edit({
      list: () => [], add: (tool) => { tools[tool.name] = tool; }, remove: () => {}, namespace: () => {},
    }) },
    session: { hook: async () => {} },
  });
  cleanups.push(pluginCleanup);
  const active = new Set();
  const invoke = (sessionId, parameters, callId = 'call_main_create') => {
    const running = tools.openchamber.execute({ action: 'session.create', parameters }, {
      sessionID: sessionId, id: callId, progress: async () => {}, signal: new AbortController().signal,
    }).then(({ content }) => JSON.parse(content));
    active.add(running);
    void running.then(() => active.delete(running), () => active.delete(running));
    return running;
  };
  cleanups.push(async () => { await f.execution.stop(); await Promise.allSettled([...active]); });
  return { ...f, owner, main, ordinary, ordinaryCaller, runtime, invoke, callback, hints, env,
    execution: () => f.execution, ordinaryCalls: () => ordinaryCalls,
    waitForMain: (running) => Promise.race([hint.promise, running.then(() => { throw new Error('Main creation returned before settlement'); })]),
    parameters: { projectId: f.project.id, prompt: 'Read the selected project.', returnResult: true },
    result: { sessionId: 'ses_createdwork', directory: f.project.path, projectId: f.project.id,
      promptDispatched: true, dispatchedAsCommand: false, resultDelivery: { status: 'pending', note: 'Waiting for the work result.' } },
  };
}
