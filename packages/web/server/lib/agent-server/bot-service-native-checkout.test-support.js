import fs from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { pathToFileURL } from 'node:url';
import { fixture } from './bot-service-main.test-support.js';
import { createAgentBotNativeCheckouts } from './bot-service-native-checkout.js';
import { botBoundaryError } from './bot-service-contract.js';
import { botGit } from '../bots/production-git.js';

/** Authenticated local RPC and real disposable Git; admission is the controlled private caller. */
export async function checkoutFixture() {
  const f = await fixture({ configureExecution: () => ({
    fetchImpl: async () => { throw new Error('Checkout allocation must not contact a provider'); },
  }) });
  const directory = f.project.path;
  await botGit(directory, ['init', '--initial-branch=main', '--quiet']);
  await botGit(directory, ['config', 'user.name', 'Fixture']);
  await botGit(directory, ['config', 'user.email', 'fixture@example.test']);
  await botGit(directory, ['config', 'commit.gpgsign', 'false']);
  await fs.writeFile(path.join(directory, 'file.txt'), 'base\n');
  await botGit(directory, ['add', '.']);
  await botGit(directory, ['commit', '-m', 'Local fixture base']);
  const base = (await botGit(directory, ['rev-parse', 'HEAD'])).trim();
  await botGit(directory, ['update-ref', 'refs/remotes/origin/main', base]);
  await botGit(directory, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);
  const request = { project: f.project, owner: { kind: 'native-session', botId: f.bot.id, sessionId: 'ses_checkoutWork' } };
  f.bot.projects[f.project.id] = 'pr';
  const current = { registered: true, request: structuredClone(request) };
  const admission = { assertCurrent: async (input) => {
    if (JSON.stringify(input) !== JSON.stringify(current.request)) throw botBoundaryError('BOT_WORK_SCOPE_MISMATCH', 409);
    const access = f.bot.projects[input.project.id];
    if (!current.registered || !f.bot.enabled || !Object.hasOwn(f.bot.projects, input.project.id)
      || access !== 'pr' && access !== 'merge') throw botBoundaryError('BOT_PROJECT_ACCESS_REQUIRED', 409);
  } };
  const build = (factory = createAgentBotNativeCheckouts) => factory(f.upstream, admission);
  return { ...f, directory, base, request, current, admission, build, port: build(),
    wire: { projectId: f.project.id, owner: request.owner },
    source: { kind: 'native-bot-checkout', projectDirectory: directory,
      projectId: f.project.id, botId: f.bot.id, sessionId: request.owner.sessionId },
    primary: async () => ({
      contents: await fs.readFile(path.join(directory, 'file.txt')),
      index: await fs.readFile(path.join(directory, '.git/index')),
      config: await fs.readFile(path.join(directory, '.git/config')),
      head: await fs.readFile(path.join(directory, '.git/HEAD')),
      sha: await botGit(directory, ['rev-parse', 'HEAD']),
      status: await botGit(directory, ['status', '--porcelain=v1', '-z']),
    }),
  };
}

/** Disposable adapter copies keep the RPC, registry and native checkout owner unchanged. */
export async function checkoutMutation(directory, mutation) {
  const url = new URL(mutation.module ?? './bot-service-native-checkout.ts', import.meta.url);
  const source = await fs.readFile(url, 'utf8');
  if (!source.includes(mutation.from)) throw new Error('Missing checkout mutation');
  const changed = source.replace(mutation.from, mutation.to);
  if (changed === source) throw new Error('Unchanged checkout mutation');
  const emitted = stripTypeScriptTypes(changed, { mode: 'strip' }).replace(/from (['"])([^'"]+)\1/g,
    (_match, _quote, specifier) => {
      const dependency = specifier.startsWith('.') ? new URL(specifier, url) : null;
      return `from ${JSON.stringify(dependency
        ? existsSync(dependency) ? dependency.href : dependency.href.replace(/\.js$/, '.ts')
        : import.meta.resolve(specifier))}`;
    });
  const file = path.join(directory, `${path.basename(url.pathname, '.ts')}-mutated.mjs`);
  await fs.writeFile(file, emitted);
  return import(/* @vite-ignore */ pathToFileURL(file).href);
}
