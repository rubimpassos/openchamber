import { afterEach, describe, expect, test } from 'bun:test';
import http from 'node:http';
import net from 'node:net';
import { createOAuthLoopbackRedirects, readLoopbackRedirect } from './oauth-loopback-redirect.mjs';

const freePort = () => new Promise((resolve) => {
  const probe = http.createServer();
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

const authorizationUrl = (redirectUri, state = 'state-1') => {
  const url = new URL('https://provider.example.com/authorize');
  url.searchParams.set('redirect_uri', redirectUri);
  if (state) url.searchParams.set('state', state);
  return url.href;
};

const servers = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

describe('readLoopbackRedirect', () => {
  test.each([
    ['another machine', authorizationUrl('https://chamber.example.com/callback')],
    ['no port', authorizationUrl('http://127.0.0.1/callback')],
    ['no state', authorizationUrl('http://127.0.0.1:4100/callback', '')],
    ['no redirect', 'https://provider.example.com/authorize?state=s'],
    ['not an address', 'nonsense'],
  ])('ignores a sign-in with %s', (_label, url) => {
    expect(readLoopbackRedirect(url)).toBeNull();
  });
});

describe('createOAuthLoopbackRedirects', () => {
  test('answers the final address of the sign-in it waits for, and only that one', async () => {
    const port = await freePort();
    const redirects = createOAuthLoopbackRedirects();
    const url = authorizationUrl(`http://127.0.0.1:${port}/callback`);
    expect(await redirects.open(url)).toBe(true);
    const address = redirects.wait(url);

    expect((await fetch(`http://127.0.0.1:${port}/other?state=state-1`)).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${port}/callback?code=c&state=wrong`)).status).toBe(404);
    const landed = await fetch(`http://127.0.0.1:${port}/callback?code=c&state=state-1`);

    expect(landed.status).toBe(200);
    expect(await address).toBe(`http://127.0.0.1:${port}/callback?code=c&state=state-1`);
    // The port is free again.
    const next = http.createServer();
    servers.push(next);
    await new Promise((resolve, reject) => { next.once('error', reject); next.listen(port, '127.0.0.1', resolve); });
  });

  test('answers a malformed address without ending the wait', async () => {
    const port = await freePort();
    const redirects = createOAuthLoopbackRedirects();
    const url = authorizationUrl(`http://127.0.0.1:${port}/callback`);
    await redirects.open(url);
    const address = redirects.wait(url);

    const status = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '//' }, (response) => { response.resume(); resolve(response.statusCode); }).once('error', reject);
    });
    expect(status).toBe(404);

    await fetch(`http://127.0.0.1:${port}/callback?code=c&state=state-1`);
    expect(await address).toContain('code=c');
  });

  test('listens where an IPv6 return address points', async () => {
    const port = await freePort();
    const redirects = createOAuthLoopbackRedirects();
    const url = authorizationUrl(`http://[::1]:${port}/callback`);
    expect(await redirects.open(url)).toBe(true);
    const address = redirects.wait(url);

    await fetch(`http://[::1]:${port}/callback?code=c&state=state-1`);
    expect(await address).toBe(`http://[::1]:${port}/callback?code=c&state=state-1`);
  });

  test('frees the port while a browser holds a connection it never used', async () => {
    const port = await freePort();
    const redirects = createOAuthLoopbackRedirects();
    const url = authorizationUrl(`http://127.0.0.1:${port}/callback`);
    await redirects.open(url);
    const idle = net.connect(port, '127.0.0.1');
    idle.on('error', () => {});
    await new Promise((resolve) => idle.once('connect', resolve));

    await redirects.release(url);

    expect(await redirects.open(authorizationUrl(`http://127.0.0.1:${port}/callback`, 'next'))).toBe(true);
    await redirects.release(authorizationUrl(`http://127.0.0.1:${port}/callback`, 'next'));
  });

  test('gives the port to a newer sign-in', async () => {
    const port = await freePort();
    const redirects = createOAuthLoopbackRedirects();
    const [older, newer] = ['old', 'new'].map((state) => authorizationUrl(`http://127.0.0.1:${port}/callback`, state));
    await redirects.open(older);
    const abandoned = redirects.wait(older);
    expect(await redirects.open(newer)).toBe(true);
    const current = redirects.wait(newer);

    expect(await abandoned).toBeNull();
    await fetch(`http://127.0.0.1:${port}/callback?error=access_denied&state=new`);
    expect(await current).toContain('error=access_denied');
  });

  test('leaves a port another program receives the browser on', async () => {
    const holder = http.createServer();
    servers.push(holder);
    await new Promise((resolve) => holder.listen(0, '127.0.0.1', resolve));

    const redirects = createOAuthLoopbackRedirects();
    const url = authorizationUrl(`http://127.0.0.1:${holder.address().port}/callback`);

    expect(await redirects.open(url)).toBe(false);
    expect(await redirects.wait(url)).toBeNull();
  });

  test('ends the wait when the page releases it', async () => {
    const port = await freePort();
    const url = authorizationUrl(`http://127.0.0.1:${port}/callback`);
    const redirects = createOAuthLoopbackRedirects();
    await redirects.open(url);
    const address = redirects.wait(url);

    await redirects.release(authorizationUrl(`http://127.0.0.1:${port}/callback`, 'someone-else'));
    await redirects.release(url);

    expect(await address).toBeNull();
  });
});
