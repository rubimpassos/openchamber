import fs from 'node:fs/promises';
import { afterEach, expect, it } from 'vitest';
import { createBotStore } from './store.js';
import { createBotItem } from './schema.js';
import { createBotSetupAgent } from './setup-agent.js';
import { createBotSetupMembership } from './setup-membership.js';

const directories = [];
afterEach(async () => { for (const directory of directories.splice(0)) await fs.rm(directory, { recursive: true, force: true }); });

it.each([false, true])('refuses a retired worker with cleared metadata, archived=%s', async (archived) => {
  const projectsDirPath = await fs.mkdtemp('/tmp/opencode/bot-setup-membership-');
  directories.push(projectsDirPath);
  const store = createBotStore({ projectsDirPath });
  const item = createBotItem({ id: 'item', botId: 'bot', source: { kind: 'manual', id: 'request' }, title: 'Investigation', now: 1 });
  await store.update('loja', (snapshot) => ({ snapshot: { ...snapshot, items: [item] } }));
  const effect = { key: 'stage:1', kind: 'session.create', inputDigest: 'a'.repeat(64), createdAt: 1, updatedAt: 1,
    authority: { service: 'opencode', identityId: 'bot', revision: 1, target: 'loja' } };
  for (const state of [
    { state: 'prepared' }, { state: 'dispatching', owner: { pid: 1, host: 'fixture' } },
    { state: 'succeeded', receipt: { id: 'session-receipt', sessionId: 'ses_old_worker' } },
  ]) await store.update('loja', (snapshot) => ({ snapshot: { ...snapshot, items: snapshot.items.map((entry) =>
    ({ ...entry, effects: [{ ...effect, ...state }] })) } }));
  await store.update('loja', (snapshot) => ({ snapshot: { ...snapshot, items: snapshot.items.map((entry) =>
    ({ ...entry, state: 'stopped', finishedAt: 2, sessions: { fixing: 'ses_new_worker' } })) } }));
  if (archived) await store.archive('loja', { before: 3 });
  const isBotSession = createBotSetupMembership({ store: createBotStore({ projectsDirPath }),
    listProjects: async () => [{ id: 'loja' }], mainBotFor: async () => null });
  const agent = createBotSetupAgent({ supported: true, isEnabled: async () => true, isBotSession,
    readSession: async (id) => ({ id, metadata: {} }), listProjects: async () => [{ id: 'loja', path: '/repo/loja' }],
    listIdentities: async () => [] });

  for (const sessionId of ['ses_old_worker', 'ses_new_worker']) {
    await expect(agent.execute({ sessionId, callId: 'catalog', input: { action: 'setup.catalog' } }))
      .rejects.toMatchObject({ code: 'BOT_SETUP_ORDINARY_SESSION_REQUIRED' });
  }

  expect(await agent.execute({ sessionId: 'ses_ordinary', callId: 'catalog', input: { action: 'setup.catalog' } }))
    .toEqual({ identities: [], projects: [{ id: 'loja', path: '/repo/loja', label: 'loja' }] });
});
