import fs from 'node:fs/promises';
import path from 'node:path';
import { OpenCode } from '@opencode/client';
import { createBotMainSessions } from './main-sessions.js';
import { createOwnerBotMainSessions } from './owner-main-sessions.js';
import { fixture as executionFixture } from '../agent-server/bot-service-main.test-support.js';
import { prepareBotMainMigration } from '../host-install/migration-main-sessions.js';
import { copyEntry } from '../host-install/migration-copy.js';
import { botMainMigrationKey } from '../host-install/bot-main-migration.js';

/** Existing authenticated service fixture, with associations produced by the real offline copy owner. */
export async function fixture({ legacy = false } = {}) {
  const f = await executionFixture({ configureExecution: ({ root }) => ({
    chatsDir: path.join(root, 'agent-home/.config/openchamber/chats'),
    isSessionArchived: async () => false,
  }) });
  f.deps.clientFor = (directory) => {
    f.clientDirectories.push(directory);
    return OpenCode.make({ baseUrl: f.nativeOrigin, headers: { 'x-opencode-directory': encodeURIComponent(directory) } });
  };
  await f.restart();
  const humanHome = path.join(f.root, 'human');
  const agentHome = path.join(f.root, 'agent-home');
  const oldData = path.join(humanHome, '.config/openchamber');
  const oldChats = path.join(oldData, 'chats');
  const localOptions = { dataDir: oldData,
    clientFor: f.deps.clientFor, knowledge: f.deps.sessionKnowledgeRuntime, now: () => 17 };
  if (!legacy) localOptions.chatsDir = oldChats;
  const local = createBotMainSessions(localOptions);
  const retained = await local.ensure(f.bot.id, async () => ({ title: f.bot.name, selection: f.request.capture.selection }));
  const ownerData = path.join(f.root, 'owner');
  const key = `${botMainMigrationKey(f.bot.id)}.json`;
  const oldFile = path.join(oldData, 'bots/main-sessions', key);
  const bytes = await fs.readFile(oldFile, 'utf8');
  const oldDatabase = path.join(humanHome, '.local/share/opencode');
  await fs.mkdir(oldDatabase, { recursive: true });
  await fs.writeFile(path.join(oldDatabase, 'opencode.db'), 'Controlled native-peer store');
  await fs.writeFile(path.join(retained.directory, 'marker.txt'), 'Exact retained directory');
  const account = { uid: process.getuid(), gid: process.getgid(), home: humanHome };
  const context = { root: '/', source: oldData, frontData: ownerData, agentData: f.deps.dataDir, owner: account,
    front: account, agent: { ...account, home: agentHome }, dryRun: false,
    botRoot: path.join(oldData, 'bot-worktrees'), trustedBotWorktrees: [],
    system: { chown: async () => {}, isActive: async () => 'inactive',
      runResult: async () => { throw new Error('Main migration must not run a privileged command'); } },
    manifest: { files: [], blockedProjects: [] } };
  const commit = await prepareBotMainMigration(context, { oldData, oldChats, agentHome });
  await copyEntry(context, { source: oldFile, target: path.join(ownerData, 'bots/main-sessions', key), kind: 'front-door', account: 'front', strict: true });
  await fs.cp(oldDatabase, path.join(agentHome, '.local/share/opencode'), { recursive: true });
  await commit();
  const migrationFile = path.join(ownerData, 'bots/main-migrations', key);
  const migration = JSON.parse(await fs.readFile(migrationFile, 'utf8'));
  const hiddenHome = `${humanHome}-retained`;
  await fs.rename(humanHome, hiddenHome);
  const messages = [{ id: 'msg_originaluser', type: 'user', text: 'Keep the retained question.' },
    { id: 'msg_originalassistant', type: 'assistant', content: [{ type: 'text', text: 'Keep the retained answer.' }] }];
  const transcript = structuredClone(messages);
  const moves = [];
  const moveControls = { drop: false, afterMove: null };
  f.nativeApp.get('/api/session/:id/message', (_req, res) => res.json({ data: transcript, cursor: {} }));
  f.nativeApp.post('/api/session/:id/move', async (req, res) => {
    const info = f.sessions.get(req.params.id);
    moves.push({ sessionId: req.params.id, destination: req.body.directory, context: decodeURIComponent(req.get('x-opencode-directory') ?? '') });
    transcript.push({ id: 'msg_nativemove', type: 'location-switched', location: { directory: req.body.directory } });
    info.location = { directory: req.body.directory };
    await moveControls.afterMove?.();
    if (moveControls.drop) return res.destroy();
    return res.sendStatus(204);
  });
  const options = { dataDir: ownerData, upstream: f.upstream,
    readBot: async (id) => id === f.bot.id ? f.bot : null, listProjects: async () => [f.project],
    select: async () => { throw new Error('Retained relocation must not allocate or select a model'); } };
  f.clientDirectories.splice(0);
  return { ...f, retained, migration, migrationFile, bytes, file: path.join(ownerData, 'bots/main-sessions', key),
    ownerData, messages, transcript, moves, moveControls, humanHome, hiddenHome,
    owner: createOwnerBotMainSessions(options), reopen: () => createOwnerBotMainSessions(options) };
}
