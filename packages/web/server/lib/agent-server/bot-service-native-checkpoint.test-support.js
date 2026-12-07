import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { expect } from 'vitest';
import { transferFixture, ID } from './space-transfer.fixture.js';
import { cleanups, serve } from './bot-service-main.test-support.js';
import { createUiAuth } from '../ui-auth/ui-auth.js';
import { createAgentUpstream } from './agent-upstream.js';
import { registerBotServiceRoutes } from './bot-service-routes.js';
import { createBotNativeCheckoutExecutionHandlers } from '../bots/agent-execution-native-checkout.js';
import { createAgentBotNativeCheckouts } from './bot-service-native-checkout.js';
import { createSpaceRecords } from '../spaces/space-records.js';
import { runCommand } from '../spaces/run-command.js';
import { hostState } from '../spaces/code-in-bait.js';
import { botBoundaryError } from './bot-service-contract.js';

export const regressionTest = 'const assert = require("node:assert/strict");\nassert.equal(require("./calculator.cjs")(2, 3), 5);\n';
export const runCalculator = (directory) => runCommand(process.execPath, [path.join(directory, 'calculator.test.cjs')],
  { cwd: directory, timeoutMs: 5000, maxOutputBytes: 8192 });

export async function checkpointFixture() {
  const f = await transferFixture({ nativeCheckout: true });
  fs.writeFileSync(path.join(f.repo, 'calculator.cjs'), 'module.exports = (a, b) => a - b;\n');
  f.g(['add', 'calculator.cjs']);
  f.g(['commit', '--no-gpg-sign', '-m', 'Calculator start']);
  const arrived = await f.codeIn.bringCodeIn({ ...f.input, mode: 'clean' });
  const inside = f.local.local(arrived.spacePath);
  createSpaceRecords({ dataDir: f.dependencies.dataDir }).write(ID, {
    repository: f.repo, source: f.source, spacePath: arrived.spacePath, base: arrived.base,
    network: { mode: 'open', domains: [] },
  });
  const retained = { repository: f.repo, spaceId: ID, spacePath: arrived.spacePath, source: f.source };
  const requests = [];
  const controls = { reply: null, after: null, registered: true };
  const deps = { dataDir: f.dataDir, readSettings: async () => ({
    projects: controls.registered ? [f.production.project] : [],
  }) };
  const handlers = createBotNativeCheckoutExecutionHandlers(deps);
  const auth = createUiAuth({ password: 'disposable-checkpoint' });
  cleanups.push(() => auth.dispose());
  const app = express();
  app.post('/auth/session', express.json(), auth.handleSessionCreate);
  app.use('/api', auth.requireAuth);
  registerBotServiceRoutes(app, { services: { agentServer: true, execute: async (operation, input) => {
    requests.push(structuredClone(input));
    const result = await handlers[operation](input);
    await controls.after?.();
    return controls.reply ? controls.reply(result) : result;
  } } });
  const server = await serve(app);
  const upstream = createAgentUpstream({ url: server.origin, token: 'disposable-checkpoint' });
  cleanups.push(() => upstream.close());
  const current = { request: null, allowed: true };
  const admission = { assertCurrent: async (request) => {
    if (!current.allowed || JSON.stringify(request) !== JSON.stringify(current.request)) throw botBoundaryError('BOT_WORK_SCOPE_MISMATCH');
    expect([request, request.project, request.owner, request.checkpoint].every(Object.isFrozen)).toBe(true);
  } };
  const port = createAgentBotNativeCheckouts(upstream, admission);
  const capture = (regressionSha, resultSha = regressionSha, parentSha = arrived.start) => ({
    ...f.nativeRequest, checkpoint: { spaceId: ID, startSha: arrived.start, regressionSha, resultSha, parentSha },
  });
  const state = () => ({ primary: hostState(f.projectDirectory), native: hostState(f.repo) });
  return { ...f, inside, arrived, retained, requests, controls, deps, handlers, upstream, admission, port, current, capture, state, server };
}
