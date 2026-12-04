import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spyOn } from 'bun:test';
import { BotServiceError } from './services/contracts.js';
import { advanceBotCheckout, botGit } from './production-git.js';
import { commitFiles, productionFixture } from './production.test-support.js';
import { loadCheckoutModules } from './production-worktree-module.test-support.js';

/** An already promoted, ordinary local result. Transfer and quarantine are outside this fixture's boundary. */
export async function adoptionFixture(native = true) {
  const f = await productionFixture();
  try {
    const modules = await loadCheckoutModules(path.join(f.root, 'emitted'));
    const owner = modules.owner.createNativeCheckoutOwner(f.dataDir);
    f.bot.isolated = true;
    const request = { project: f.project, owner: { kind: 'native-session', botId: f.bot.id, sessionId: 'ses_native' } };
    const checkout = native ? await owner.create(request) : await f.makeWorktrees().create(f.request);
    if (!native) Object.assign(f.item, { worktree: checkout.directory, branch: checkout.branch });
    const file = native ? path.join(f.dataDir, 'bot-worktrees', 'native',
      `${createHash('sha256').update(request.owner.sessionId).digest('hex')}.json`) : `${checkout.directory}.json`;
    const spaceId = 'a1b2c3d4e5f6';
    const source = native ? { kind: 'native-bot-checkout', projectDirectory: f.directory, projectId: f.project.id,
      botId: f.bot.id, sessionId: request.owner.sessionId } : { kind: 'bot-checkout', projectDirectory: f.directory,
      projectId: f.project.id, botId: f.bot.id, itemId: f.item.id, checkoutKey: f.request.key };
    const association = { spaceId, source };
    const resultDirectory = path.join(f.root, 'result');
    await botGit(f.directory, ['worktree', 'add', '--quiet', '--detach', resultDirectory, checkout.baseSha]);
    const resultSha = await commitFiles(resultDirectory, { 'old.js': 'export const value = 2;\n', 'result.txt': 'promoted result\n' }, 'Local result');
    const ref = `refs/openchamber/spaces/${spaceId}/start`;
    const resultRef = `refs/openchamber/spaces/${spaceId}/result`;
    await botGit(checkout.directory, ['update-ref', ref, checkout.baseSha, '0'.repeat(40)]);
    await botGit(checkout.directory, ['update-ref', resultRef, resultSha, '0'.repeat(40)]);
    const sidecar = path.join(f.dataDir, 'space-transfer', `${spaceId}.json`);
    const metadata = { version: 1, mode: 'clean', directory: checkout.directory, repository: checkout.directory,
      prefix: '', objectFormat: 'sha1', base: checkout.baseSha, staged: checkout.baseSha, start: checkout.baseSha,
      branch: checkout.branch, identity: { name: 'Local fixture', email: 'fixture@example.test' }, ref, shallow: [], source };
    await fs.mkdir(path.dirname(sidecar), { recursive: true });
    await fs.writeFile(sidecar, JSON.stringify(metadata), { mode: 0o600 });
    const access = { allowed: true, checks: [] };
    const admission = {
      readSettings: async () => ({ projects: [f.project] }),
      assertCurrent: async (current) => {
        // File-lock ownership is part of this private operation's admission contract.
        await fs.stat(`${file}.lock`);
        access.checks.push(current);
        if (!access.allowed) throw new BotServiceError('BOT_PROJECT_ACCESS_REQUIRED', 'Current correction access is required.');
      },
    };
    const adoption = { ...request, resultSha, association };
    return { ...f, legacyRequest: f.request, modules, owner, request, checkout, file, sidecar, metadata, source, spaceId, resultSha, resultRef,
      resultDirectory, association, access, admission, adoption,
      reopen: () => modules.owner.createNativeCheckoutOwner(f.dataDir),
      readRecord: async () => JSON.parse(await fs.readFile(file, 'utf8')),
      adopt: () => native ? owner.adoptIsolated(adoption, admission)
        : modules.worktrees.createProductionBotWorktrees({ dataDir: f.dataDir, context: f.context, readItem: async () => f.item })
          .adoptIsolated({ ...f.request, resultSha, association }),
    };
  } catch (error) { await f.close(); throw error; }
}

export async function primaryState(f) {
  return {
    head: await botGit(f.directory, ['rev-parse', 'HEAD']),
    branch: await botGit(f.directory, ['symbolic-ref', 'HEAD']),
    status: await botGit(f.directory, ['status', '--porcelain=v1', '-z']),
    index: await fs.readFile(path.join(f.directory, '.git', 'index')),
    config: await fs.readFile(path.join(f.directory, '.git', 'config')),
    tracked: await fs.readFile(path.join(f.directory, 'old.js'), 'utf8'),
    untracked: await fs.readFile(path.join(f.directory, 'user-work'), 'utf8'),
  };
}

export async function interruptAdoption(f, owner = f.owner, phase = 'ready') {
  const rename = fs.rename.bind(fs);
  const interrupted = spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    const state = to === f.file ? JSON.parse(await fs.readFile(from, 'utf8')).state : null;
    if (state === (phase === 'materialized' ? 'adopting' : phase)) {
      if (state === 'adopting') await rename(from, to);
      if (phase === 'materialized') {
        await advanceBotCheckout({ directory: f.checkout.directory, fromSha: f.base, resultSha: f.resultSha });
      }
      throw Object.assign(new Error('Interrupted native adoption write'), { code: 'EIO' });
    }
    return rename(from, to);
  });
  try { return await owner.adoptIsolated(f.adoption, f.admission); }
  finally { interrupted.mockRestore(); }
}
