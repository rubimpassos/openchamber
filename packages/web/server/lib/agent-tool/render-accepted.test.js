import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { afterEach, expect, it, vi } from 'vitest';

import { createOpenChamberControlService } from '../openchamber-control/service.js';
import { createAgentToolRuntime } from './runtime.js';

const cleanups = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const startRenderTool = async (control = {}) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openchamber-render-accepted-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  const service = createOpenChamberControlService({
    buildOpenCodeUrl: (route) => `http://127.0.0.1:1${route}`,
    getOpenCodeAuthHeaders: () => ({}),
    createClient: () => ({ session: { get: async ({ sessionID }) => ({ id: sessionID, metadata: {} }) } }),
    sessionService: { resolveDirectory: async () => '/repo' },
    ...control,
  });
  const runtime = createAgentToolRuntime({
    crypto,
    fsPromises: fs,
    path,
    instanceDir: dataDir,
    getActivePort: () => 3901,
    resolveSessionDirectory: async () => '/repo',
    executeAction: (...args) => service.execute(...args),
  });
  const directory = await runtime.materializePlugin({ includeControl: false, includeWeb: false, includeMemory: false, includeRender: true });
  const app = express();
  runtime.registerRoutes(app, express);
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  vi.stubEnv('OPENCHAMBER_AGENT_TOOL_URL', `http://127.0.0.1:${server.address().port}/api/openchamber/agent-tool`);
  vi.stubEnv('OPENCHAMBER_AGENT_TOOL_TOKEN', runtime.createChildEnv().OPENCHAMBER_AGENT_TOOL_TOKEN);
  const plugin = await import(pathToFileURL(path.join(directory, 'index.js')).href);
  let tool;
  cleanups.push(await plugin.default.setup({
    location: { directory: '/repo' },
    agent: { list: async () => ({ data: [] }), transform: async (edit) => edit({ list: () => [], update: () => {} }) },
    tool: { list: async () => [], transform: (edit) => edit({ list: () => [], add: (added) => { tool = added; }, remove: () => {}, namespace: () => {} }) },
    session: { hook: async () => {} },
  }));
  const call = async (parameters, onProgress = () => {}) => {
    const progress = [];
    const result = await tool.execute({ action: 'render.page', parameters }, {
      sessionID: 'ses_1',
      id: 'call_1',
      signal: new AbortController().signal,
      progress: async ({ openchamber_render: update }) => {
        progress.push(update);
        onProgress(update);
      },
    });
    return { result: JSON.parse(result.content), progress };
  };
  return { service, call };
};

it('tells the chat an accepted page is accepted while the call still runs, and returns what the chat reports', async () => {
  const { service, call } = await startRenderTool();
  const { result, progress } = await call({ ui: 'root = Stack([missingThing])', title: 'Probe' }, (update) => {
    if (update.accepted && update.ok === undefined) service.answerPage({ sessionId: 'ses_1', callId: 'call_1', notDrawn: ['Undefined names: missingThing'] });
  });
  expect(result).toMatchObject({ ok: true, data: { answer: { reason: 'ui-not-drawn' }, note: expect.stringContaining('Undefined names: missingThing') } });
  expect(progress.map(({ accepted, ok }) => ({ accepted, ok }))).toEqual([
    { accepted: undefined, ok: undefined },
    { accepted: true, ok: undefined },
    { accepted: true, ok: true },
  ]);
});

it('keeps saying accepted when a captured Bot page has already started its stream', async () => {
  const artifact = { id: 'page-1' };
  const { service, call } = await startRenderTool({ artifacts: { capture: async () => artifact } });
  const { result, progress } = await call({ ui: 'root = Stack([missingThing])', title: 'Probe' }, (update) => {
    if (update.accepted && update.ok === undefined) service.answerPage({ sessionId: 'ses_1', callId: 'call_1', notDrawn: ['Undefined names: missingThing'] });
  });
  expect(result).toMatchObject({ ok: true, data: { artifact, answer: { reason: 'ui-not-drawn' } } });
  expect(progress.map(({ accepted, ok }) => ({ accepted, ok }))).toEqual([
    { accepted: undefined, ok: undefined },
    { accepted: undefined, ok: undefined },
    { accepted: true, ok: undefined },
    { accepted: true, ok: true },
  ]);
});

it('never reports a refused page as accepted', async () => {
  const { call } = await startRenderTool();
  const { result, progress } = await call({ ui: 'root = Stack([])', html: '<p>hi</p>', title: 'Probe' });
  expect(result).toMatchObject({ ok: false, error: { message: expect.stringContaining('not both') } });
  expect(progress.some(({ accepted }) => accepted)).toBe(false);
});
