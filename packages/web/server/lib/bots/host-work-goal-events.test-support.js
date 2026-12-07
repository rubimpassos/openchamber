import http from 'node:http';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import express from 'express';
import { afterEach, vi } from 'vitest';
import { hostWorkQueueFixture } from './host-work-queue.test-support.js';
import { createGlobalMessageStreamHub } from '../event-stream/global-hub.js';
import { createGlobalMessageStreamWsBridge } from '../event-stream/global-ws-bridge.js';
import { registerOpenCodeProxy } from '../opencode/proxy.js';
import { createSpaceEventSources } from '../spaces/space-events.js';
import { createSpaceSessionIndex } from '../spaces/space-sessions.js';

const requestFetch = globalThis.fetch;
const cleanups = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });
const listen = (server) => new Promise((resolve) => server.listen(0, 'localhost', resolve));
const closeServer = async (server) => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
};

class Socket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  sent = [];
  waiting = new Set();
  send(text) {
    const frame = JSON.parse(text);
    this.sent.push(frame);
    for (const wait of this.waiting) {
      if (!wait.accepts(frame)) continue;
      this.waiting.delete(wait);
      wait.resolve(frame);
    }
  }
  until(accepts) {
    const found = this.sent.find(accepts);
    if (found) return Promise.resolve(found);
    return new Promise((resolve) => this.waiting.add({ accepts, resolve }));
  }
  ping() {}
  close() { this.readyState = 3; this.emit('close'); }
}

export const metadataEvent = (f, id, metadata) => ({
  id, type: 'session.metadata.updated', created: Date.now(), location: { directory: f.directory },
  data: { sessionID: f.sessionId, metadata, openchamberGoalProjection: 'revoked' },
  openchamberGoalProjection: 'projected',
});

export const nextHubEvent = (hub, accepts) => new Promise((resolve) => {
  const unsubscribe = hub.subscribeEvent((event) => {
    if (!accepts(event)) return;
    unsubscribe();
    resolve(event);
  }, { spaces: true });
});

export async function goalEventFixture() {
  const upstream = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(':connected\n\n');
  });
  await listen(upstream);
  cleanups.push(() => closeServer(upstream));
  const buildOpenCodeUrl = (route) => `http://localhost:${upstream.address().port}${route}`;
  const hub = createGlobalMessageStreamHub({
    buildOpenCodeUrl, getOpenCodeAuthHeaders: () => ({}), fetchImpl: requestFetch,
    deltaCoalesceWindowMs: 0, upstreamStallTimeoutMs: 0,
  });
  const f = await hostWorkQueueFixture({ eventHub: hub });
  vi.stubGlobal('fetch', (input, options) => {
    if (new URL(typeof input === 'string' ? input : input.url ?? input).hostname !== 'localhost') {
      throw new Error('Only the synthetic loopback upstream is allowed');
    }
    return requestFetch(input, options);
  });
  const projected = nextHubEvent(hub, ({ payload }) => payload.type === 'session.metadata.updated');
  const sent = f.next('broadcast', (event) => event.type === 'openchamber:message-queue.updated'
    && event.properties.session.sendingId === null && !event.properties.session.items.length);
  await f.request('/items', 'POST', f.input('Check calculator zero.'));
  await f.idle();
  await sent;
  await projected;

  const app = express();
  registerOpenCodeProxy(app, {
    OPEN_CODE_READY_GRACE_MS: 0, LONG_REQUEST_TIMEOUT_MS: 10_000,
    getRuntime: () => ({ openCodePort: upstream.address().port, isOpenCodeReady: true, openCodeNotReadySince: 0, isRestartingOpenCode: false }),
    buildOpenCodeUrl, getOpenCodeAuthHeaders: () => ({}), ensureOpenCodeApiPrefix: () => {},
    spaceEventHub: hub,
  });
  const server = http.createServer(app);
  await listen(server);
  cleanups.push(() => closeServer(server));
  const bridge = createGlobalMessageStreamWsBridge({
    globalHub: hub, ownsGlobalHub: false, wsClients: new Set(),
    processForwardedEventPayload: () => {}, heartbeatIntervalMs: 60_000,
  });
  cleanups.push(() => bridge.close());
  const streams = new Map();
  const sources = createSpaceEventSources({
    hub, index: createSpaceSessionIndex(), projectSessionMetadata: f.host.workGoalProjection.projectSessionMetadata,
    stallTimeoutMs: 0,
    requestInside: async (_spaceId, input) => {
      const stream = new PassThrough();
      stream.statusCode = 200;
      stream.headers = { 'content-type': input.path === '/api/sessions/status' ? 'application/json' : 'text/event-stream' };
      if (input.path === '/api/sessions/status') stream.end('{"sessions":{}}');
      else streams.set(input.path, stream);
      return stream;
    },
  });
  cleanups.push(() => sources.close());
  const ready = nextHubEvent(hub, ({ payload }) => payload.type === 'openchamber:space-stream');
  sources.sync([f.state.spaces[0].id]);
  await ready;
  return {
    ...f, hub, streams,
    event: (accepts) => nextHubEvent(hub, accepts),
    writeChild: (...events) => streams.get('/api/event').write(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')),
    async socket(cursor = '') {
      const socket = new Socket();
      cleanups.push(() => socket.close());
      bridge.accept(socket, { requestedLastEventId: cursor });
      await socket.until((frame) => frame.type === 'ready');
      return socket;
    },
    async sse() {
      const controller = new AbortController();
      cleanups.push(() => controller.abort());
      const response = await requestFetch(`http://localhost:${server.address().port}/api/global/event`, { signal: controller.signal });
      const reader = response.body.getReader();
      let pending = '';
      const decoder = new TextDecoder();
      return {
        close: () => controller.abort(),
        async next() {
          for (;;) {
            const boundary = pending.indexOf('\n\n');
            if (boundary !== -1) {
              const block = pending.slice(0, boundary);
              pending = pending.slice(boundary + 2);
              const data = block.split('\n').find((line) => line.startsWith('data: '));
              if (data) return JSON.parse(data.slice(6));
            } else {
              const result = await reader.read();
              if (result.done) throw new Error('Synthetic SSE ended before its metadata event');
              pending += decoder.decode(result.value, { stream: true });
            }
          }
        },
      };
    },
  };
}
