import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import express from 'express';
import { z } from 'zod';
import { BOT_WORK_SPACE_INBOX_ROUTE } from './work-space-inbox.js';
import { createBotChildServer } from './host-child.js';
import type { createBotWorkSessions } from './work-sessions.js';
import { nativeAuthorityFixture } from './native-artifacts-authority.test-support.js';
import type { SessionMetadata } from '../openchamber-sessions/session-metadata-store.js';
import { createUiAuth } from '../ui-auth/ui-auth.js';
import { createSpaceDispatcher } from '../spaces/dispatcher.js';
import { BOT_ARTIFACT_SPACE_ROUTE } from '../agent-server/bot-artifact-service-contract.js';
import { isString } from '../shared/guards.js';

export const SPACE_ID = 'abcdef123456';

/** Real child routes and host origin admission over a controlled, loopback-only Space peer. */
export async function inboxHarness({ authenticated = false }: { readonly authenticated?: boolean } = {}) {
  const fixture = await nativeAuthorityFixture();
  const rootSessionId = fixture.origin.sessionId;
  const metadata: { sessionId: string; patch: SessionMetadata }[] = [];
  const state = {
    settleAttempts: 0, failNextSettle: false, attempt: Promise.withResolvers<void>(),
    autoPull: true, woke: Promise.withResolvers<void>(),
    metadata,
    transformSettlement: (body: string) => body,
    afterCaptured: async () => {},
    logins: 0, refuseNextNative: false, beforeNativeRead: async () => {},
  };
  const child = createBotChildServer({
    dataDir: path.join(fixture.root, 'child'),
    readSession: async (id) => {
      const stored = fixture.sessions.get(id);
      if (!stored) throw new Error(`The controlled Space has no session ${id}`);
      const binding = await fixture.work.read(id);
      const marker = binding && binding.role === 'work' && binding.space
        ? { openchamber: { automation: { source: 'bot' as const, role: 'work' as const, botId: binding.botId,
          projectId: binding.projectId, mainSessionId: binding.mainSessionId } } }
        : null;
      return Object.assign({
        id: stored.id, projectID: stored.projectID, cost: stored.cost,
        tokens: { input: stored.tokens.input, output: stored.tokens.output, reasoning: stored.tokens.reasoning,
          cache: { read: stored.tokens.cache.read, write: stored.tokens.cache.write } },
        time: Object.assign({ created: stored.time.created, updated: stored.time.updated },
          stored.time.archived == null ? undefined : { archived: stored.time.archived }),
        location: { directory: stored.location.directory },
      }, stored.parentID ? { parentID: stored.parentID } : undefined, marker ? { metadata: marker } : undefined);
    },
    updateMetadata: async (sessionId, patch) => {
      state.metadata.push({ sessionId, patch });
      if (z.object({ openchamber: z.object({ botWorkPending: z.string() }) }).safeParse(patch).success) {
        state.woke.resolve();
        if (state.autoPull) pull();
      }
      if (z.object({ openchamber: z.object({ botArtifactCaptured: z.string() }) }).safeParse(patch).success) await state.afterCaptured();
    },
  });
  const app = express();
  const auth = authenticated ? createUiAuth({ password: 'disposable-calculator-child', readSettingsFromDiskMigrated: async () => ({}) }) : null;
  if (auth) {
    app.post('/auth/session', express.json(), (req, res) => { state.logins += 1; return auth.handleSessionCreate(req, res); });
    app.use('/api', (req, res, next) => {
      if (state.refuseNextNative && req.originalUrl.startsWith(`${BOT_ARTIFACT_SPACE_ROUTE}/native/`)) {
        state.refuseNextNative = false;
        return res.status(401).json({ error: 'UI authentication required' });
      }
      next();
    });
    app.use('/api', auth.requireAuth);
    app.use('/api', async (req, res, next) => {
      if (req.originalUrl.startsWith(`${BOT_ARTIFACT_SPACE_ROUTE}/native/`)) await state.beforeNativeRead();
      if (!res.destroyed) next();
    });
  }
  child.registerRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, 'localhost', () => resolve()));
  const address = server.address();
  if (!address || isString(address)) throw new Error('The loopback Space server has no port');
  const origin = `http://localhost:${address.port}`;
  const dispatcher = auth ? createSpaceDispatcher({ transport: {
    listSpaceIds: async () => ({ ids: [SPACE_ID], failure: null }),
    readToken: async () => 'disposable-calculator-child',
    connect: async () => net.connect({ host: 'localhost', port: address.port }),
  } }) : null;
  fixture.host.dispatcher = { requestInside: (spaceId, input) => new Promise((resolve, reject) => {
    if (spaceId !== SPACE_ID) {
      reject(new Error('Only the captured Space can be contacted'));
      return;
    }
    if (!input.path.startsWith(BOT_WORK_SPACE_INBOX_ROUTE) && !input.path.startsWith(BOT_ARTIFACT_SPACE_ROUTE)
      && input.path !== '/api/openchamber/render/answer') {
      resolve(fixture.peer(input));
      return;
    }
    if (input.path.endsWith('/settle')) {
      state.settleAttempts += 1;
      state.attempt.resolve();
      if (state.failNextSettle) {
        state.failNextSettle = false;
        reject(new Error('Fixture settlement unavailable'));
        return;
      }
    }
    const body = input.body && input.path.endsWith('/settle') ? state.transformSettlement(input.body.toString()) : input.body;
    if (dispatcher) {
      resolve(dispatcher.requestInside(spaceId, Object.assign({}, input, body === undefined ? undefined : { body })));
      return;
    }
    const request = http.request(origin + input.path, Object.assign({},
      input.method ? { method: input.method } : undefined,
      input.headers ? { headers: input.headers } : undefined,
    ), (incoming) => resolve(Object.assign(incoming, { statusCode: incoming.statusCode ?? 0 })));
    request.on('error', reject);
    request.end(body ?? undefined);
  }) };
  const refuseCreate = async () => {
    throw new Error('Artifact origin calls must never reach auxiliary creation');
  };
  let pullWork = () => fixture.work.pullDelegation(SPACE_ID, rootSessionId, refuseCreate);
  const pull = () => { void pullWork().catch((failure) => { console.error('[pull] failed:', failure); }); };
  const pullWith = (work: ReturnType<typeof createBotWorkSessions>) => {
    pullWork = () => work.pullDelegation(SPACE_ID, rootSessionId, refuseCreate);
  };
  const callOrigin = (callId = fixture.origin.callId, messageId = fixture.origin.messageId, sessionId = rootSessionId) =>
    child.handleTool({ sessionId, callId, action: 'work.artifact-origin', input: { messageId } });
  return {
    fixture, rootSessionId, state, child, callOrigin, pullWith, app, origin, pull: () => pullWork(),
    async close() {
      await child.stop();
      dispatcher?.close();
      auth?.dispose();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await fixture.close();
    },
  };
}
