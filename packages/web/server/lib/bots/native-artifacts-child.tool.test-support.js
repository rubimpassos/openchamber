import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect } from 'vitest';
import { createAgentToolRuntime } from '../agent-tool/runtime.js';
import { createOpenChamberControlService } from '../openchamber-control/service.js';
import { registerRenderPageAnswerRoute } from '../openchamber-control/routes.js';
import { artifactIdFor } from './artifacts-contract.js';
import { nativeArtifactCaptureScope } from './native-artifacts-transport.js';
import { inboxHarness, SPACE_ID } from './native-artifacts-authority.inbox.test-support.js';
import { botSpaceFetch } from './isolated-transport.js';

const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

export async function managedHarness(format = 'html', nativeCapture = true, authenticated = false) {
  const h = await inboxHarness({ authenticated });
  cleanups.push(() => h.close());
  const f = h.fixture;
  const content = format === 'html' ? ' <title>Calculator result</title><p>2 + 3 = 5</p> '
    : ' \nroot = Stack([Text("2 + 3 = 5")])\n ';
  const input = { action: 'render.page', [format]: content, title: ' Calculator result ', artifactFor: 'result', awaitAnswer: true };
  // The plugin's flattened callback and the SDK's original parameters must normalize identically.
  f.tool.state.input = { action: 'render.page', parameters: { ...input, awaitAnswer: 'true' } };
  const waits = [];
  const state = { waiting: Promise.withResolvers() };
  const client = await f.getClient();
  const control = createOpenChamberControlService({
    readSettingsFromDiskMigrated: async () => ({}), sanitizeProjects: () => [],
    buildOpenCodeUrl: (route) => `http://space.invalid${route}`, getOpenCodeAuthHeaders: () => ({}),
    sessionService: {}, scheduledTaskService: {}, createClient: () => client,
    admitBotControl: h.child.admitControl, artifacts: h.child.artifacts.capture,
    nativeArtifacts: nativeCapture ? h.child.nativeArtifacts : null,
    onPageWaitChange: (change) => { waits.push(change.type); if (change.type === 'waiting') state.waiting.resolve(); },
  });
  registerRenderPageAnswerRoute(h.app, control.answerPage);
  const managed = createAgentToolRuntime({ crypto, fsPromises: fs, path, instanceDir: path.join(f.root, 'child'),
    getActivePort: () => null, executeAction: control.execute,
    resolveSessionDirectory: async () => (await f.work.read(f.origin.sessionId)).directory });
  const cancellation = new AbortController();
  cleanups.push(() => cancellation.abort());
  const start = (renderInput = input, signal) => managed.execute({
    tool: 'openchamber_render', input: renderInput, sessionID: f.origin.sessionId,
    messageID: f.origin.messageId, callID: f.origin.callId, contextSessionId: 'unrelated',
  }, { signal: signal ? AbortSignal.any([signal, cancellation.signal]) : cancellation.signal });
  const pageFetch = authenticated ? botSpaceFetch(f.host, SPACE_ID) : fetch;
  const answer = async () => {
    const response = await pageFetch(`${h.origin}/api/openchamber/render/answer`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: f.origin.sessionId, callId: f.origin.callId, summary: 'Use 5', data: { selected: 5 } }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ answered: true });
  };
  const wait = (run) => Promise.race([state.waiting.promise, run.then((result) => {
    throw new Error(`Render ended before its ordinary page wait: ${JSON.stringify(result)}`);
  })]);
  const manifest = async () => {
    const admitted = await f.authority.admit(f.origin);
    return h.child.nativeArtifacts.manifest(nativeArtifactCaptureScope(admitted), artifactIdFor(f.origin));
  };
  const assertUncaptured = async (run) => {
    const result = await Promise.race([run, state.waiting.promise.then(() => {
      throw new Error('A refused capture opened a page wait');
    })]);
    expect(result).toMatchObject({ ok: false });
    expect(result.data).toBeUndefined();
    expect(waits).toEqual([]);
    expect(h.state.metadata.filter(({ patch }) => patch.openchamber?.botArtifactCaptured)).toEqual([]);
    await expect(fs.access(path.join(f.root, 'child', 'bots', 'artifact-captures', 'catalogs')))
      .rejects.toMatchObject({ code: 'ENOENT' });
  };
  return { ...h, input, content, start, answer, wait, pageState: state, waits, manifest, assertUncaptured };
}
