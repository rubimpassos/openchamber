import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { OpenCode } from '@opencode/client';
import { createBotMainSessions } from './main-sessions.js';
import { botNoticeIds } from '../message-queue/bot-notice.js';

const roots = [];
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });

const fixture = async ({ sync = async () => true, managedChats = false } = {}) => {
  const root = await fs.mkdtemp('/tmp/opencode/bot-main-'); roots.push(root);
  const sessions = new Map();
  const created = [];
  const synthetics = [];
  const client = { session: {
    get: OpenCode.make({ baseUrl: 'http://opencode.invalid', fetch: async (url) => {
      const sessionID = new URL(url).pathname.split('/').pop();
      const info = sessions.get(sessionID);
      return info ? Response.json({ data: info })
        : Response.json({ _tag: 'SessionNotFoundError', sessionID, message: 'Session not found' }, { status: 404 });
    } }).session.get,
    create: async (input) => { created.push(input.id); sessions.set(input.id, { ...input, id: input.id }); return input; },
    update: async () => {}, synthetic: async (input) => { synthetics.push(input); },
  } };
  let clock = 1;
  const chatsDir = path.join(root, 'chats');
  const options = { dataDir: root };
  if (managedChats) options.chatsDir = chatsDir;
  const main = createBotMainSessions({ ...options, clientFor: () => client, knowledge: { sync }, now: () => clock++ });
  const prepare = async () => ({ selection: { providerID: 'provider', modelID: 'model' }, title: 'Bot' });
  return { main, sessions, created, synthetics, prepare, root, chatsDir };
};

it('opens one main chat per bot inside managed Chats, without a project folder', async () => {
  // Given a bot. When its main chat is opened twice.
  const f = await fixture({ managedChats: true });
  const first = await f.main.ensure('bot', f.prepare);
  const second = await f.main.ensure('bot', f.prepare);

  // Then one root lead exists outside any project, marked as the bot's main chat.
  expect(second).toEqual(first);
  expect(f.created).toEqual([first.sessionId]);
  expect(path.dirname(first.directory)).toBe(path.join(f.chatsDir, 'bots'));
  expect(f.sessions.get(first.sessionId).metadata.openchamber).toEqual({ lead: { at: first.createdAt },
    automation: { source: 'bot', role: 'main', botId: 'bot', notify: 'attention' } });
  expect(await f.main.botFor(first.sessionId)).toBe('bot');
});

it('does not advertise a main chat address until creation settles and recovers the same session on retry', async () => {
  let available = false;
  const f = await fixture({ sync: async () => {
    if (!available) throw new Error('Knowledge is not ready');
    return true;
  } });

  await expect(f.main.ensure('bot', f.prepare)).rejects.toThrow('Knowledge is not ready');
  expect(await f.main.read('bot')).toBeNull();

  available = true;
  const ready = await f.main.ensure('bot', f.prepare);
  expect(await f.main.read('bot')).toEqual(ready);
  expect(f.created).toEqual([ready.sessionId]);
});

it.each([['deleted', (info, sessions) => sessions.delete(info.id)], ['archived', (info) => { info.time = { archived: 5 }; }]])(
  'opens a new main chat when the previous one was %s', async (_label, remove) => {
    // Given a main chat the user then removed.
    const f = await fixture();
    const first = await f.main.ensure('bot', f.prepare);
    remove(f.sessions.get(first.sessionId), f.sessions);

    // When the main chat is opened again.
    const next = await f.main.ensure('bot', f.prepare);

    // Then a new session replaces it, and the old one no longer belongs to the bot.
    expect(next.sessionId).not.toBe(first.sessionId);
    expect(f.created).toEqual([first.sessionId, next.sessionId]);
    expect(await f.main.botFor(first.sessionId)).toBeNull();
    expect(await f.main.ensure('bot', f.prepare)).toEqual(next);
  });

it('delivers a work update naming the real item and keeps the legacy message ID namespace', async () => {
  // Given a ready main chat.
  const f = await fixture();
  const session = await f.main.ensure('bot', f.prepare);

  // When a coordinator item update is delivered to it.
  await f.main.notice('bot', { projectId: 'project', itemId: 'item-1', eventId: 'main:item-1:ready', text: 'Bot work update' });

  // Then the row carries the actual addresses for the Open item action, resumes nothing,
  // and its ID stays derivable from the legacy bot-main identity so old notices dedup.
  expect(f.synthetics).toEqual([{ sessionID: session.sessionId, text: 'Bot work update', resume: false,
    metadata: { source: 'openchamber-notice', kind: 'bot', projectId: 'project', itemId: 'item-1', eventId: 'main:item-1:ready' },
    id: botNoticeIds({ projectId: 'bot-main', itemId: 'bot', eventId: 'main:item-1:ready' }).messageId }]);
});
