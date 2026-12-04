import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { pathToFileURL } from 'node:url';
import { productionFixture } from './production.test-support.js';
import { loadCheckoutModules } from './production-worktree-module.test-support.js';
import { createBotServiceContext } from './service-context.js';
import { createNativeWorkPublicationReservation } from './native-work-publication-reservation.js';
import { BotServiceError } from './services/contracts.js';
import { createBotIdentityStore } from './identities.js';
import { botGit } from './production-git.js';

/** Real private checkout, identity store and service context; provider traffic stays on loopback. */
export async function reservationFixture() {
  const f = await productionFixture();
  const state = { status: 404, response: {}, defaultBranch: 'main', userStatus: 200, offline: false,
    started: false, historyAllowed: true, requests: [], checks: [] };
  const server = createServer((req, res) => {
    state.requests.push({ method: req.method, path: req.url, authorization: req.headers.authorization });
    if (state.offline && req.url !== '/user') { req.destroy(); return; }
    let status = 200;
    let body;
    if (req.url === '/user') { status = state.userStatus; body = { id: 42, login: 'selected-bot' }; }
    else if (req.url === '/repos/acme/app') body = { default_branch: state.defaultBranch };
    else if (req.url.startsWith('/repos/acme/app/git/ref/heads/')) { status = state.status; body = state.response; }
    else { status = 400; body = {}; }
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const identities = createBotIdentityStore({ dataDir: f.dataDir,
      readGitHubAccount: async (id, revision) => ['selected-account', 'other-account'].includes(id) && revision === 1
        ? { credentialId: id, credentialRevision: revision, status: 'valid',
          accessToken: 'fixture-selected-token', providerUserId: 'github.com#42' } : null });
    const context = createBotServiceContext({ identities, services: f.services,
      policyOptions: { env: {}, paths: [] },
      fetchImpl: (url, options) => fetch(`http://127.0.0.1:${server.address().port}${new URL(url).pathname}`, options) });
    const modules = await loadCheckoutModules(path.join(f.root, 'reservation-owner'));
    const checkouts = modules.owner.createNativeCheckoutOwner(f.dataDir);
    const sessionId = 'ses_native_reservation';
    const request = { project: f.project, owner: { kind: 'native-session', botId: f.bot.id, sessionId } };
    const checkout = await checkouts.create(request);
    const current = { local: true, bot: { ...f.bot, enabled: true, projects: { [f.project.id]: 'pr' } },
      work: { sessionId, botId: f.bot.id, projectId: f.project.id, directory: f.directory,
        role: 'work', mainSessionId: 'ses_main', parentSessionId: 'ses_main' } };
    const admission = {
      readSettings: async () => ({ projects: [f.project] }),
      withCurrent: async (_sessionId, operation) => operation(current),
      assertHistory: async (_current, scope, identity) => {
        state.checks.push({ scope, identity });
        if (!state.historyAllowed || state.started && !scope.publication) {
          throw new BotServiceError('BOT_PUBLICATION_ALREADY_STARTED', 'Controlled private history refusal.');
        }
      },
    };
    const build = (factory = createNativeWorkPublicationReservation) => factory({ context, checkouts, admission });
    const close = async () => {
      await new Promise((resolve) => server.close(resolve));
      await f.close();
    };
    return { ...f, identities, close, state, current, admission, checkouts, checkout, sessionId, request, build, adapter: build(),
      primary: async () => ({
        file: await fs.readFile(path.join(f.directory, 'old.js'), 'utf8'),
        index: await fs.readFile(path.join(f.directory, '.git/index')),
        head: await fs.readFile(path.join(f.directory, '.git/HEAD'), 'utf8'),
        sha: await botGit(f.directory, ['rev-parse', 'HEAD']),
        status: await botGit(f.directory, ['status', '--porcelain=v1', '-z']),
      }) };
  } catch (error) {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    await f.close();
    throw error;
  }
}

/** Sensitivity copies alter only this adapter and keep the downstream owners real. */
export async function reservationMutation(directory, mutation) {
  const url = new URL('./native-work-publication-reservation.ts', import.meta.url);
  const source = stripTypeScriptTypes(await fs.readFile(url, 'utf8'), { mode: 'strip' });
  if (!source.includes(mutation.from)) throw new Error(`Missing mutation: ${mutation.name}`);
  const changed = source.replace(mutation.from, mutation.to);
  if (changed === source) throw new Error(`Unchanged mutation: ${mutation.name}`);
  const emitted = changed.replace(/from (['"])([^'"]+)\1/g,
    (_match, _quote, specifier) => {
      const dependency = specifier.startsWith('.') ? new URL(specifier, url) : null;
      const resolved = dependency ? existsSync(dependency) ? dependency.href
        : dependency.href.replace(/\.js$/, '.ts') : import.meta.resolve(specifier);
      return `from ${JSON.stringify(resolved)}`;
    });
  const file = path.join(directory, `${mutation.name}-reservation.mjs`);
  await fs.writeFile(file, emitted);
  return import(/* @vite-ignore */ pathToFileURL(file).href);
}
