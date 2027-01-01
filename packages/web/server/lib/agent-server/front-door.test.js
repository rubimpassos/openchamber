import http from 'node:http';
import net from 'node:net';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAgentUpstream } from './agent-upstream.js';
import { createFrontDoor, frontDoorRequestGate } from './front-door.js';
import { CLAIMED_SOCKET_PATH, createNodeSockets } from '../nodes/sockets.js';
import { createNoTransitGuard } from '../nodes/no-transit.js';
import { openRouteConnection } from '../nodes/transport.js';
import { createDictationRuntime } from '../dictation/runtime.js';
import { createRequestSecurityRuntime } from '../security/request-security.js';
import { markHubRequest } from '../upstreams/own-origin.js';

const cleanup = [];
const security = createRequestSecurityRuntime({ readSettingsFromDiskMigrated: async () => null });
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}`;
}
async function fixture(handle, { spaces = null, fromHub = false, mergeMachineSessions = async (payload) => payload, machineAwareHostLimit = (limit) => limit } = {}) {
  const agent = http.createServer((req, res) => {
    if (req.url === '/auth/session') {
      req.resume();
      res.setHeader('set-cookie', 'oc_ui_session=test-agent-cookie; Max-Age=3600');
      res.end('{}');
    } else handle(req, res);
  });
  const agentUrl = await listen(agent);
  const upstream = createAgentUpstream({ url: agentUrl, token: 'disposable-test' });
  const app = express();
  const server = security.guardServer(http.createServer(app), () => true);
  const door = createFrontDoor({
    upstream, getSpacesHost: () => spaces, mergeMachineSessions, machineAwareHostLimit, hub: {},
    uiAuthController: { enabled: true, ensureSessionToken: async (req) => req.headers.cookie === 'owner=authorized' ? 'owner' : null },
    isRequestOriginAllowed: (req) => req.headers.origin === 'http://owner.test',
  });
  cleanup.push(() => door.close());
  app.use(frontDoorRequestGate);
  app.use((req, res, next) => req.headers.authorization === 'Bearer owner-only' ? next() : res.status(401).end());
  if (fromHub) app.use((req, _res, next) => { markHubRequest(req, 'hub-server'); next(); });
  app.use(door.middleware);
  app.use((_req, res) => res.status(418).end('owner local route'));
  server.on('upgrade', door.upgradeHandler);
  const url = await listen(server);
  const fetchDoor = (path, options = {}) => fetch(`${url}${path}`, { ...options, headers: { authorization: 'Bearer owner-only', ...options.headers } });
  return { agent, upstream, url, fetchDoor, server, app };
}

const refusedStatus = (address, headers) => new Promise((resolve) => {
  const ws = new WebSocket(address.replace('http:', 'ws:'), { headers });
  ws.on('unexpected-response', (_req, res) => { res.resume(); ws.terminate(); resolve(res.statusCode); });
  ws.on('error', () => {});
});

describe('agent forwarding through the space dispatcher', () => {
  it('leaves a machine terminal upgrade to the machine router alone', async () => {
    const { server, agent, url } = await fixture((_req, res) => res.end('{}'));
    const remote = new WebSocketServer({ noServer: true });
    agent.on('upgrade', (req, socket, head) => remote.handleUpgrade(req, socket, head, (ws) => {
      ws.on('message', (bytes) => ws.send(bytes));
    }));
    cleanup.push(() => { for (const ws of remote.clients) ws.terminate(); remote.close(); });
    const connection = openRouteConnection({ kind: 'direct', url: `http://127.0.0.1:${agent.address().port}` }, { controlDirectory: null, relay: null });
    const machines = createNodeSockets({
      isBlocked: () => false, blockedMessage: 'blocked', isKnown: async () => true,
      reachOf: () => 'online', want: () => undefined,
      authorize: async () => ({ bind: () => true, release: () => undefined }),
      openSocket: (_id, target) => connection.openSocket({ ...target, headers: {} }),
    });
    cleanup.push(() => { machines.close(); connection.close(); });
    server.prependListener('upgrade', machines.upgradeHandler);

    const ws = new WebSocket(`${url.replace('http:', 'ws:')}/api/terminal/ws?directory=/nodes/a1b2c3d4e5f6/repo`, {
      headers: { cookie: 'owner=authorized', origin: 'http://owner.test' },
    });
    cleanup.push(() => ws.terminate());
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    const echoed = new Promise((resolve, reject) => {
      ws.once('message', (bytes) => resolve(bytes.toString()));
      ws.once('error', reject);
      ws.once('close', () => reject(new Error('The machine socket closed before replying')));
    });
    ws.send('machine-input');
    expect(await echoed).toBe('machine-input');
  });

  it.each([
    ['/api/session/ses_one', { id: 'ses_one', title: 'Kept' }],
    ['/api/session', [{ id: 'ses_one', title: 'Kept' }]],
  ])('answers a browser that revalidates an unchanged %s', async (path, payload) => {
    // Given an agent that tags its answers the way Express does.
    const agentApp = express();
    agentApp.get(path, (_req, res) => res.json(payload));
    const { fetchDoor } = await fixture((req, res) => agentApp(req, res));
    const first = await fetchDoor(path);
    const etag = first.headers.get('etag');
    expect(await first.json()).toEqual(payload);
    expect(etag).toBeTruthy();
    // When the browser asks again with the tag it holds. Then its copy is confirmed.
    const second = await fetchDoor(path, { headers: { 'if-none-match': etag, 'cache-control': 'max-age=0' } });
    expect(second.status).toBe(304);
  });
  it('keeps owner authentication ahead of forwarding', async () => {
    // Given an authenticated front door and an uncalled agent.
    const handle = vi.fn((_req, res) => res.end('{}'));
    const { url } = await fixture(handle);
    // When a browser has no owner credential.
    const response = await fetch(`${url}/api/session`);
    // Then the agent is never contacted.
    expect(response.status).toBe(401);
    expect(handle).not.toHaveBeenCalled();
  });
  it('strips owner credentials and streams the body to the exact agent route', async () => {
    // Given a body that must not be consumed by an owner parser.
    const { fetchDoor, agent } = await fixture(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ path: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() }));
    });
    // When credentials are present in headers and the query.
    const response = await fetchDoor('/api/Echo?oc_url_token=owner-url&oc_client_token=owner-token&keep=yes', {
      method: 'POST', body: 'payload', headers: { cookie: 'owner-secret=value', origin: 'http://owner.test', 'x-forwarded-host': 'owner.test' },
    });
    const result = await response.json();
    // Then only the agent cookie and host cross the boundary, and parameter case survives.
    expect(result.path).toBe('/api/Echo?keep=yes');
    expect(result.body).toBe('payload');
    expect(result.headers).toMatchObject({ cookie: 'oc_ui_session=test-agent-cookie', host: `127.0.0.1:${agent.address().port}` });
    for (const header of ['authorization', 'origin', 'x-forwarded-host']) expect(result.headers[header]).toBeUndefined();
  });
  it.each([
    ['this computer', {}, 'secure'],
    ['a proxy over HTTPS', { 'x-forwarded-proto': 'https', 'x-real-ip': '203.0.113.9' }, 'secure'],
    ['a proxy over plain HTTP', { 'x-forwarded-proto': 'http', 'x-real-ip': '192.168.1.20' }, 'plain'],
    ['a caller naming its own verdict', { 'x-forwarded-for': '192.168.1.20', 'x-openchamber-client-connection': 'secure' }, 'plain'],
  ])('tells the agent how the client connected from %s', async (_name, headers, expected) => {
    // Given an agent that sees only the front door's loopback hop.
    const { fetchDoor } = await fixture((req, res) => res.end(req.headers['x-openchamber-client-connection']));
    // When a request arrives. Then the front door's verdict travels with it.
    expect(await (await fetchDoor('/api/environment', { headers })).text()).toBe(expected);
  });
  it.each([
    ['this computer', {}, (url) => url],
    ['a public address behind a proxy', { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'chamber.test' }, () => 'https://chamber.test'],
    ['a caller naming its own address', { 'x-openchamber-client-origin': 'https://elsewhere.test' }, (url) => url],
  ])('tells the agent the address the client used from %s', async (_name, headers, expected) => {
    // Given an agent that sees only the front door's loopback hop.
    const { url, fetchDoor } = await fixture((req, res) => res.end(req.headers['x-openchamber-client-origin']));
    // When a request arrives. Then the address a sign-in must return to travels with it.
    expect(await (await fetchDoor('/api/integration/mcp_abc/connect/oauth', { headers })).text()).toBe(expected(url));
  });
  it.each(['/api/mcp/oauth/docs/callback', '/api/guests/files/oauth/callback', '/api/tracker/ext-jira/oauth/callback'])('shows the page a sign-in ends on at %s, without scripts', async (route) => {
    // Given an agent answering a sign-in callback with a page of its own.
    const { fetchDoor } = await fixture((_req, res) => {
      res.setHeader('content-type', 'text/html');
      res.end('<h1>Signed in</h1>');
    });
    // When the browser returns from the provider.
    const response = await fetchDoor(`${route}?code=1&state=2`);
    // Then it reads as a page, and the owner's address runs nothing from it.
    expect(response.headers.get('content-type')).toBe('text/html');
    expect(response.headers.get('content-security-policy')).toBe('sandbox');
  });
  it('refuses saved environment to a paired hub before the agent hears of it', async () => {
    // Given a hub's request, which would reach the agent under the front door's own sign-in.
    const handle = vi.fn((_req, res) => res.end('{}'));
    const { fetchDoor } = await fixture(handle, { fromHub: true });
    // When it names the environment routes, or any other agent route.
    for (const path of ['/api/environment', '/api/environment/projects/path_project']) {
      const response = await fetchDoor(path);
      expect([path, response.status, (await response.json()).code]).toEqual([path, 403, 'host_only_route']);
    }
    expect(handle).not.toHaveBeenCalled();
    // Then only the environment is closed to it.
    expect((await fetchDoor('/api/git/status')).status).toBe(200);
  });
  it.each([
    ['/api/page', 'text/html', undefined, 'text/plain; charset=utf-8', null],
    ['/api/fs/raw', 'image/svg+xml', undefined, 'application/octet-stream', 'attachment'],
    ['/api/fs/raw', 'image/png', undefined, 'image/png', null],
    ['/api/fs/preview/file', 'text/html', 'sandbox allow-same-origin', 'text/html', null],
  ])('owns response policy for %s %s', async (route, type, csp, expected, disposition) => {
    // Given hostile response headers, and an already-sandboxed preview positive control.
    const { fetchDoor } = await fixture((_req, res) => {
      res.setHeader('content-type', type);
      res.setHeader('set-cookie', 'owner=compromised');
      res.setHeader('access-control-allow-origin', '*');
      if (csp) res.setHeader('content-security-policy', csp);
      res.end('file bytes');
    });
    // When forwarded through the dispatcher.
    const response = await fetchDoor(route);
    // Then the owner defines sniffing, rendering and cookie behavior.
    expect(response.headers.get('content-type')).toBe(expected);
    expect(response.headers.get('content-disposition')).toBe(disposition);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('content-security-policy')).toBe(csp ? 'sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads' : null);
    expect(await response.text()).toBe('file bytes');
  });
  it('refuses redirects with an agent-specific error', async () => {
    // Given an agent trying to redirect the browser to an owner action.
    const { fetchDoor } = await fixture((_req, res) => res.writeHead(307, { location: '/api/protected-mcp' }).end());
    // When forwarded, then there is no Location to follow.
    const response = await fetchDoor('/api/file');
    expect(response.status).toBe(502);
    expect(response.headers.get('location')).toBeNull();
    expect(await response.json()).toMatchObject({ code: 'agent_redirected' });
  });
  it('merges a sanitized agent list with spaces using the existing host', async () => {
    // Given a paged agent list with fabricated provenance and a real merge owner.
    const mergeSessionList = vi.fn((list) => ({ ...list, mergedByOwner: true }));
    const { fetchDoor } = await fixture((_req, res) => res.end(JSON.stringify({ data: [
      { id: 'ses_agent', title: 'Agent', spaceId: 'fake' },
      { id: 'ses_spoof', location: { directory: '/spaces/012345abcdef/repo' } },
      { id: 'ses_space', location: { directory: '/work' } },
    ], cursor: { next: null } })), { spaces: { mergeSessionList, index: { claimedBy: (id) => id === 'ses_space' ? '012345abcdef' : null } } });
    // When the global, unscoped list is requested.
    const response = await fetchDoor('/api/session');
    // Then only sanitized records reach the existing merge function.
    expect(await response.json()).toEqual({ data: [{ id: 'ses_agent', title: 'Agent' }], cursor: { next: null }, mergedByOwner: true });
    expect(mergeSessionList).toHaveBeenCalledOnce();
  });
  it('adds the sessions of other machines to the global list, and leaves them room in the page', async () => {
    const seen = [];
    const mergeMachineSessions = vi.fn(async (payload, limit, machineId) => ({ ...payload, data: [...(machineId ? [] : payload.data), { id: 'ses_remote' }], limit }));
    const options = { mergeMachineSessions, machineAwareHostLimit: (limit) => limit - 1 };
    const answer = (req, res) => {
      seen.push(req.url);
      res.end(JSON.stringify({ data: [{ id: 'ses_agent' }], cursor: { next: 'more' } }));
    };
    const { fetchDoor } = await fixture(answer, options);

    expect(await (await fetchDoor('/api/session?limit=50')).json()).toEqual({ data: [{ id: 'ses_agent' }, { id: 'ses_remote' }], cursor: { next: 'more' }, limit: 50 });
    expect((await (await fetchDoor('/api/session?limit=50', { headers: { 'x-openchamber-machine-head': '14451656462e' } })).json()).data).toEqual([{ id: 'ses_remote' }]);
    expect(seen).toEqual(['/api/session?limit=49', '/api/session?limit=1']);
    expect(mergeMachineSessions).toHaveBeenLastCalledWith(expect.anything(), 50, '14451656462e');

    // A hub merges this server's sessions into its own list, so it gets only the ones that live here.
    mergeMachineSessions.mockClear();
    const { fetchDoor: fetchFromHub } = await fixture(answer, { ...options, fromHub: true });
    expect((await (await fetchFromHub('/api/session?limit=50')).json()).data).toEqual([{ id: 'ses_agent' }]);
    expect(mergeMachineSessions).not.toHaveBeenCalled();
  });
  it.each(['/api/session/ses_gone', '/api/session?limit=5'])('passes on the error the agent answered for %s', async (path) => {
    const failure = { _tag: 'SessionNotFoundError', message: 'Session not found' };
    const { fetchDoor } = await fixture((_req, res) => { res.statusCode = 404; res.end(JSON.stringify({ ...failure, spaceId: 'forged' })); });
    const response = await fetchDoor(path);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(failure);
  });
  it.each([
    ['a page instead of JSON', '<html>private</html>'],
    ['a Space folder', JSON.stringify({ message: 'private', directory: '/spaces/012345abcdef/repo' })],
  ])('keeps the status but not the body when the agent error holds %s', async (_name, body) => {
    const { fetchDoor } = await fixture((_req, res) => { res.statusCode = 503; res.end(body); });
    const response = await fetchDoor('/api/session/ses_one');
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'agent_error', code: 'agent_error' });
  });
  it('keeps the status an agent chose out of the errors owner routes answer with', async () => {
    const { upstream } = await fixture((_req, res) => { res.statusCode = 404; res.end('{}'); });
    const error = await upstream.json('/api/session/ses_one').catch((failure) => failure);
    expect(error).toMatchObject({ code: 'agent_unreachable' });
    expect(error).not.toHaveProperty('status');
    expect(error).not.toHaveProperty('statusCode');
  });
  it.each([
    ['/api/session/ses_one', 'not json'],
    ['/api/session', '{"data":"not a list"}'],
  ])('names an unreadable agent answer for %s instead of calling the agent unreachable', async (path, body) => {
    const { fetchDoor } = await fixture((_req, res) => res.end(body));
    const response = await fetchDoor(path);
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: 'agent_invalid_response' });
  });
  it('fails unreachable agent requests rather than using a local route', async () => {
    // Given an agent that has stopped after the fixture was created.
    const { agent, fetchDoor } = await fixture((_req, res) => res.end('{}'));
    await new Promise((resolve) => agent.close(resolve));
    // When a project route is requested, then no owner execution occurs.
    const response = await fetchDoor('/api/git/status');
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: 'agent_unreachable' });
  });
  it('checks scoped and paged lists and detail responses without merging them with Spaces', async () => {
    const mergeSessionList = vi.fn();
    const seen = [];
    const { fetchDoor } = await fixture((req, res) => {
      seen.push({ path: req.url, directory: req.headers['x-opencode-directory'] });
      const valid = { id: 'ses_agent', location: { directory: '/work' } };
      const forged = { id: 'ses_fake', location: { directory: '/spaces/012345abcdef/repo' } };
      res.end(JSON.stringify(req.url.startsWith('/api/session/ses_fake') ? forged : { data: [valid, forged], cursor: { next: 'next-page' } }));
    }, { spaces: { mergeSessionList } });
    const response = await fetchDoor('/api/session?cursor=page-2', { headers: { 'x-opencode-directory': '/work' } });
    expect((await response.json()).data).toHaveLength(1);
    expect(seen[0]).toEqual({ path: '/api/session?cursor=page-2', directory: '/work' });
    expect(mergeSessionList).not.toHaveBeenCalled();
    const detail = await fetchDoor('/api/session/ses_fake');
    expect(detail.status).toBe(502);
    expect(await detail.json()).toMatchObject({ code: 'agent_session_refused' });
  });
  it('serves dictation on the owner server after its own sign-in and origin checks', async () => {
    const { server, app, url } = await fixture((_req, res) => res.end('{}'));
    const dictation = createDictationRuntime({
      app, server, express, modelsDir: '/unused',
      service: { createSttSession: async () => ({ error: 'unused', retryable: false }), shutdown: async () => {} },
      uiAuthController: { enabled: true, ensureSessionToken: async (req) => req.headers.cookie === 'owner=authorized' ? 'owner' : null },
      isRequestOriginAllowed: async (req) => req.headers.origin === 'http://owner.test',
      rejectWebSocketUpgrade: security.rejectWebSocketUpgrade,
    });
    cleanup.push(() => dictation.stop());
    expect(await refusedStatus(`${url}/api/dictation/ws`, { origin: 'http://owner.test' })).toBe(401);
    expect(await refusedStatus(`${url}/api/dictation/ws`, { cookie: 'owner=authorized', origin: 'http://evil.test' })).toBe(403);
    const ws = new WebSocket(`${url.replace('http:', 'ws:')}/API/Dictation/WS`, { headers: { cookie: 'owner=authorized', origin: 'http://owner.test' } });
    cleanup.push(() => ws.terminate());
    const first = await new Promise((resolve, reject) => { ws.once('message', (bytes) => resolve(JSON.parse(bytes.toString()))); ws.once('error', reject); });
    expect(first).toEqual({ type: 'ready', opencodeVoice: true });
  });
  it('leaves no refused socket for a later handler to answer again', async () => {
    const { server, url } = await fixture((_req, res) => res.end('{}'));
    const offered = [];
    server.on('upgrade', (req) => offered.push(req.url));
    expect(await refusedStatus(`${url}/api/openchamber/realtime-proxy/ws`, {})).toBe(403);
    expect(await refusedStatus(`${url}/api/spaces/012345abcdef/api/terminal/ws`, {})).toBe(404);
    expect(offered).toEqual([CLAIMED_SOCKET_PATH, CLAIMED_SOCKET_PATH]);
  });
  it.each(['/api/openchamber/nodes/socket', '/api/event/ws', '/'])('survives a client that resets the socket nobody answered at %s', async (path) => {
    const { server, url } = await fixture((_req, res) => res.end('{}'));
    const upgraded = new Promise((resolve) => server.once('upgrade', (_req, socket) => resolve(socket)));
    const client = net.connect(Number(new URL(url).port), '127.0.0.1');
    client.on('error', () => {});
    client.write(`GET ${path} HTTP/1.1\r\nHost: owner.test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
    const socket = await upgraded;
    const closed = new Promise((resolve) => socket.once('close', resolve));
    client.resetAndDestroy();
    await closed;
  });
  it('waits for the machine router to tell a hub from the owner before refusing a space socket', async () => {
    const { server, url } = await fixture((_req, res) => res.end('{}'));
    const guard = createNoTransitGuard({ hubOfToken: async () => null });
    server.prependListener('upgrade', guard.guardUpgrade((_req, socket) => socket.end('HTTP/1.1 418 Space\r\nConnection: close\r\n\r\n')));
    expect(await refusedStatus(`${url}/api/spaces/012345abcdef/api/terminal/ws`, { authorization: 'Bearer oc_client_owner' })).toBe(418);
  });
  it('forwards terminal frames both ways only after owner auth and origin checks', async () => {
    // Given an agent socket endpoint that echoes frames.
    const { agent, url } = await fixture((_req, res) => res.end('{}'));
    const wsServer = new WebSocketServer({ noServer: true });
    let upgrades = 0;
    agent.on('upgrade', (req, socket, head) => {
      upgrades += 1;
      expect(req.headers.cookie).toBe('oc_ui_session=test-agent-cookie');
      expect(req.headers.origin).toBe(`http://127.0.0.1:${agent.address().port}`);
      wsServer.handleUpgrade(req, socket, head, (ws) => ws.on('message', (bytes) => ws.send(bytes)));
    });
    cleanup.push(() => { for (const ws of wsServer.clients) ws.terminate(); wsServer.close(); });
    const denied = (headers) => refusedStatus(`${url}/api/terminal/ws`, headers);
    // When owner auth or origin is missing, then the upstream sees no handshake.
    expect(await denied({ origin: 'http://owner.test' })).toBe(401);
    expect(await denied({ cookie: 'owner=authorized', origin: 'http://evil.test' })).toBe(403);
    expect(upgrades).toBe(0);
    const ws = new WebSocket(`${url.replace('http:', 'ws:')}/api/terminal/ws`, { headers: { cookie: 'owner=authorized', origin: 'http://owner.test' } });
    cleanup.push(() => ws.terminate());
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    const echoed = new Promise((resolve) => ws.once('message', (bytes) => resolve(bytes.toString())));
    ws.send('terminal-input');
    expect(await echoed).toBe('terminal-input');
    expect(upgrades).toBe(1);
  });
});
