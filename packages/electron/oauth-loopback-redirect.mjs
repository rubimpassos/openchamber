import http from 'node:http';
import { z } from 'zod';
import { renderOauthCallbackPage } from '@openchamber/web/server/lib/shared/oauth-callback-page.js';

const WAIT_MS = 10 * 60_000;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const authorizationUrlSchema = z.string().max(16_384).url();

export const readLoopbackRedirect = (authorizationUrl) => {
  const parsed = authorizationUrlSchema.safeParse(authorizationUrl);
  if (!parsed.success) return null;
  const { searchParams } = new URL(parsed.data);
  const state = searchParams.get('state');
  const redirect = URL.parse(searchParams.get('redirect_uri') ?? '');
  if (!state || redirect?.protocol !== 'http:' || !LOOPBACK_HOSTS.has(redirect.hostname) || !redirect.port) return null;
  return {
    state, port: Number(redirect.port), path: redirect.pathname, origin: redirect.origin,
    host: redirect.hostname === '[::1]' ? '::1' : '127.0.0.1',
  };
};

const page = (res, status, title, message) => {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', connection: 'close' });
  res.end(renderOauthCallbackPage({ title, message }));
};

const bind = (server, port, host) => new Promise((resolve) => {
  server.once('error', () => resolve(null));
  server.listen(port, host, () => resolve(server));
});

export const createOAuthLoopbackRedirects = ({ waitMs = WAIT_MS } = {}) => {
  const waits = new Map();
  let opening = Promise.resolve();

  const waitFor = (authorizationUrl) => {
    const redirect = readLoopbackRedirect(authorizationUrl);
    const wait = redirect ? waits.get(redirect.port) : undefined;
    return wait?.state === redirect?.state ? wait : undefined;
  };

  const listen = async (authorizationUrl) => {
    const redirect = readLoopbackRedirect(authorizationUrl);
    if (!redirect) return false;
    const { state, port, path, origin, host } = redirect;
    await waits.get(port)?.end(null);

    const landed = Promise.withResolvers();
    const server = http.createServer((req, res) => {
      const url = URL.parse(req.url ?? '/', origin);
      if (!url || req.method !== 'GET' || url.pathname !== path || url.searchParams.get('state') !== state) {
        page(res, 404, 'Nothing here', 'This page only receives a sign-in started in OpenChamber.');
        return;
      }
      res.once('close', () => { void end(url.href); });
      if (url.searchParams.has('error')) page(res, 200, 'Sign-in cancelled', 'You can close this tab and return to OpenChamber.');
      else page(res, 200, 'Return to OpenChamber', 'You can close this tab. OpenChamber is finishing the sign-in.');
    });
    if (!await bind(server, port, host)) return false;

    let closed = null;
    const timer = setTimeout(() => { void end(null); }, waitMs);
    timer.unref();
    const end = (address) => {
      closed ??= new Promise((resolve) => {
        clearTimeout(timer);
        waits.delete(port);
        landed.resolve(address);
        server.close(() => resolve());
        server.closeAllConnections();
      });
      return closed;
    };
    waits.set(port, { state, address: landed.promise, end });
    return true;
  };

  return {
    open: (authorizationUrl) => {
      const opened = opening.then(() => listen(authorizationUrl));
      opening = opened.catch(() => {});
      return opened;
    },
    wait: async (authorizationUrl) => await waitFor(authorizationUrl)?.address ?? null,
    release: async (authorizationUrl) => { await waitFor(authorizationUrl)?.end(null); },
  };
};
