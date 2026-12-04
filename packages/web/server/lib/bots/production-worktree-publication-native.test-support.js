import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { productionFixture } from './production.test-support.js';
import { loadCheckoutModules } from './production-worktree-module.test-support.js';
import { BotServiceError } from './services/contracts.js';

/** Disposable Git owners; native publication has only controlled read and admission ports. */
export async function nativePublicationFixture() {
  const f = await productionFixture();
  try {
    const modules = await loadCheckoutModules(path.join(f.root, 'emitted'));
    const legacy = modules.worktrees.createProductionBotWorktrees({
      dataDir: f.dataDir, context: f.context, readItem: async () => f.item,
    });
    const legacyCheckout = await legacy.create(f.request);
    Object.assign(f.item, { worktree: legacyCheckout.directory, branch: legacyCheckout.branch });
    const legacyFile = `${legacyCheckout.directory}.json`;
    const legacyRecord = JSON.parse(await fs.readFile(legacyFile, 'utf8'));
    const native = modules.owner.createNativeCheckoutOwner(f.dataDir);
    const request = { project: f.project, owner: { kind: 'native-session', botId: f.bot.id, sessionId: f.item.id } };
    const checkout = await native.create(request);
    const file = path.join(f.dataDir, 'bot-worktrees', 'native',
      `${createHash('sha256').update(request.owner.sessionId).digest('hex')}.json`);
    const registryFile = path.join(f.dataDir, 'bot-worktrees',
      `${createHash('sha256').update(legacyRecord.repositoryId).digest('hex')}.publications.json`);
    const identity = { identityId: 'private-native-identity', identityRevision: 1,
      target: { repositoryId: legacyRecord.repositoryId, owner: 'acme', repo: 'app' } };
    const state = { identity, allowed: true, started: false, defaultBranch: 'main', remotes: new Map(),
      failedRead: false, failedRemoteRead: false, checks: [], reads: [] };
    const admission = {
      readSettings: async () => ({ projects: [f.project] }),
      assertCurrent: async (scope) => {
        await fs.stat(`${file}.lock`);
        await fs.stat(`${registryFile}.lock`);
        state.checks.push(scope);
        if (!state.allowed) throw new BotServiceError('BOT_PROJECT_ACCESS_REQUIRED', 'Current publication access is required.');
        if (state.started && !scope.publication) throw new BotServiceError('BOT_PUBLICATION_ALREADY_STARTED', 'Publication history requires a captured reservation.');
        return state.identity;
      },
      readDefaultBranch: async () => {
        state.reads.push('default');
        if (state.failedRead) throw new BotServiceError('BOT_SERVICE_REJECTED', 'Controlled read failure', 'needs-you', 503);
        return state.defaultBranch;
      },
      readRemoteBranch: async (_identity, branch) => {
        state.reads.push(branch);
        if (state.failedRemoteRead) throw new BotServiceError('BOT_SERVICE_REJECTED', 'Controlled branch read refusal', 'needs-you', 403);
        return state.remotes.has(branch) ? { kind: 'present', headSha: state.remotes.get(branch) } : { kind: 'missing' };
      },
    };
    return { ...f, legacy, legacyFile, legacyRecord, native, nativeRequest: request, checkout, file, registryFile,
      publicationState: state, admission, identity,
      reopen: () => modules.owner.createNativeCheckoutOwner(f.dataDir),
      bind: (branch = 'fix/native') => native.bindPublication({ ...request, branch }, admission),
      read: () => native.readPublication(request, admission),
      record: async () => JSON.parse(await fs.readFile(file, 'utf8')),
      registry: async () => JSON.parse(await fs.readFile(registryFile, 'utf8')),
    };
  } catch (error) { await f.close(); throw error; }
}
