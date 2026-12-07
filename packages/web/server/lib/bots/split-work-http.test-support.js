import net from 'node:net';
import express from 'express';
import { createUiAuth } from '../ui-auth/ui-auth.js';
import { createSpaceDispatcher } from '../spaces/dispatcher.js';
import { cleanups, serve } from '../agent-server/bot-service-main.test-support.js';
import { createPageAnswers } from '../openchamber-control/render-page.js';
import { registerRenderPageAnswerRoute } from '../openchamber-control/routes.js';

/** The existing controlled Space peer, reached through real authenticated native forwarding. */
export async function spaceRoutes(f, { capturedRequests = false, configureChild } = {}) {
  const raw = [];
  const pages = new Map();
  const peers = new Map();
  const pageRequests = [];
  const original = f.getSpacesHost().dispatcher.requestInside;
  const pagesFor = (spaceId) => {
    if (!pages.has(spaceId)) pages.set(spaceId, createPageAnswers());
    return pages.get(spaceId);
  };
  const peerFor = async (spaceId) => {
    if (!peers.has(spaceId)) peers.set(spaceId, (async () => {
      const auth = createUiAuth({ password: 'controlled-space-password' });
      cleanups.push(() => auth.dispose());
      const child = express();
      child.post('/auth/session', express.json(), auth.handleSessionCreate);
      child.use('/api', auth.requireAuth);
      configureChild?.(child, spaceId);
      registerRenderPageAnswerRoute(child, async (input) => {
        pageRequests.push({ spaceId, input });
        return pagesFor(spaceId).answer(input);
      });
      child.use(express.raw({ type: 'application/json', limit: '4mb' }));
      child.use(async (req, res, next) => {
        try {
          if (req.path.endsWith('/prompt')) raw.push(req.body.toString());
          const response = await original(spaceId, {
            method: req.method, path: req.originalUrl, headers: req.headers, body: req.body,
          });
          res.status(response.statusCode).type('application/json');
          response.pipe(res);
        } catch (error) { next(error); }
      });
      return serve(child);
    })());
    return peers.get(spaceId);
  };
  const dispatcher = createSpaceDispatcher({ transport: {
    listSpaceIds: async () => ({ ids: f.state.spaces.map((space) => space.id), failure: null }),
    readToken: async () => 'controlled-space-password',
    connect: async (spaceId) => net.connect({ host: '127.0.0.1', port: Number(new URL((await peerFor(spaceId)).origin).port) }),
  } });
  f.getSpacesHost().dispatcher.requestInside = (spaceId, input) => capturedRequests || input.path === '/api/openchamber/render/answer'
    ? dispatcher.requestInside(spaceId, input) : original(spaceId, input);
  cleanups.push(() => dispatcher.close());
  return { middleware: dispatcher.middleware, raw, pagesFor, pageRequests };
}
