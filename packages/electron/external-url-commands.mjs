import { shell } from 'electron';
import { parseExternalUrl } from './external-url-policy.mjs';
import { createOAuthLoopbackRedirects } from './oauth-loopback-redirect.mjs';
import { opensHostWindow } from './window-navigation-guards.mjs';

export const createExternalUrlCommands = ({ findHost, openHostWindow, sessionRouteFromUrl }) => {
  const redirects = createOAuthLoopbackRedirects();

  const openExternalUrl = async ({ url }) => {
    const target = typeof url === 'string' ? url.trim() : '';
    if (!target) throw new Error('URL is required');
    const { href } = parseExternalUrl(target);
    const host = findHost(href);
    if (host && opensHostWindow(href, host, { sessionRouteFromUrl })) {
      await openHostWindow(host, sessionRouteFromUrl(href), { reuseOpenWindow: true });
    } else {
      await shell.openExternal(href);
    }
    return null;
  };

  const commands = new Map([
    ['desktop_open_external_url', openExternalUrl],
    ['desktop_open_oauth_redirect', ({ authorizationUrl }) => redirects.open(authorizationUrl)],
    ['desktop_wait_oauth_redirect', ({ authorizationUrl }) => redirects.wait(authorizationUrl)],
    ['desktop_release_oauth_redirect', async ({ authorizationUrl }) => { await redirects.release(authorizationUrl); return null; }],
  ]);

  return {
    handles: (command) => commands.has(command),
    invoke: (command, args) => commands.get(command)(args),
  };
};
