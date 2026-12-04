import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import { createAgentToolRuntime } from '../agent-tool/runtime.js';
import { createBotChildServer } from './host-child.js';
import { nativeCheckpointHostFixture } from './native-work-checkpoints.host.test-support.js';
import { SPACE_ID } from './native-work-correction.test-support.js';

/** The managed callback and both inbox owners are real; only Space HTTP runs on loopback. */
export async function nativeCheckpointToolFixture() {
  const f = await nativeCheckpointHostFixture();
  const childDir = path.join(f.host.root, 'child');
  const state = { reads: 0, settlements: 0, pending: [], replies: [],
    failSettlement: false, afterSettle: async () => {} };
  const info = { id: f.sessionId, location: { directory: f.state.placement.capture.directory }, metadata: {
    openchamber: { automation: { source: 'bot', role: 'work', botId: 'bot', projectId: f.project.id, mainSessionId: 'ses_main' } },
  } };
  const buildChild = () => createBotChildServer({
    dataDir: childDir, readSession: async (id) => ({ ...info, id }),
    updateMetadata: async (sessionId, patch) => {
      if (patch.openchamber.botWorkPending) {
        await f.composition.host.pullWorkDelegation(SPACE_ID, sessionId, async () => {
          throw new Error('Checkpoint calls must never reach auxiliary creation');
        });
      } else state.pending.push({ sessionId, patch });
    },
  });
  let child = buildChild();
  const app = express();
  let routes = express();
  child.registerRoutes(routes);
  app.use((req, res, next) => routes(req, res, next));
  app.get('/api/session/:sessionId', (req, res) => {
    state.reads++;
    res.json({ data: { ...info, id: req.params.sessionId } });
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, 'localhost', resolve));
  const origin = `http://localhost:${server.address().port}`;
  f.spacesHost.dispatcher = { requestInside: (id, input) => new Promise((resolve, reject) => {
    if (id !== SPACE_ID) return reject(new Error('Only the captured Space can be contacted'));
    if (input.path.endsWith('/settle') && state.failSettlement) {
      state.failSettlement = false;
      return reject(new Error('Fixture settlement unavailable'));
    }
    const request = http.request(origin + input.path, { method: input.method, headers: input.headers }, (response) => {
      if (input.path.endsWith('/settle')) {
        state.settlements++;
        state.replies.push(JSON.parse(input.body).reply);
        void state.afterSettle().then(() => resolve(response), reject);
      } else resolve(response);
    });
    request.on('error', reject);
    request.end(input.body);
  }) };
  const runtime = createAgentToolRuntime({
    crypto, fsPromises: fs, path, instanceDir: path.join(childDir, 'instance'), getActivePort: () => server.address().port,
    executeBotAction: (request, options) => child.handleTool(request, options),
  });
  const call = (phase, callId = `call_${phase}`) => runtime.execute({
    tool: 'openchamber_bot', sessionID: f.sessionId, callID: callId,
    input: { action: 'work.checkpoint', phase },
  });
  return { ...f, get child() { return child; }, childDir, runtime, toolState: state, call,
    async reopenChild() {
      await child.stop();
      child = buildChild();
      routes = express();
      child.registerRoutes(routes);
    },
    async close() {
      await f.composition.host.stop();
      await child.stop();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await f.composition.close();
    },
  };
}
