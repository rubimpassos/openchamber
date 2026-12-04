import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { installSuggestedTasksDom } from '@/lib/test-utils/suggestedTasks.fixture';
import { newBotDraft } from '@/lib/bots/config';
import type { ToolPart } from '@/lib/opencode/model';

const dom = installSuggestedTasksDom();
const originalFetch = globalThis.fetch;
const backgroundResponse = (input: RequestInfo | URL) => {
  const path = input instanceof Request ? input.url : String(input);
  if (path.includes('/api/fs/home')) return Response.json({ home: '/home/test', chatsRoot: '/home/test/chats' });
  if (path.includes('/api/config/settings')) return Response.json({ homeDirectory: '/home/test', projects: [] });
  return Response.json({ data: [] });
};
globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => backgroundResponse(input), originalFetch);
const { I18nProvider } = await import('@/lib/i18n');
const { BotSetupCard } = await import('./BotSetupCard');
const { configureRuntimeUrlResolver } = await import('@/lib/runtime-url');
const { isBotSetupProposal } = await import('@/lib/bots/setup-call');
let root: Root;
const proposalId = 'a42caec7-9f30-4b24-b4fb-379e169235f4';
const reviewId = 'ac7d5da2-c726-46c2-8c06-6355f9c0604b';
const bot = { ...newBotDraft(), id: `bot_${proposalId}`, name: 'Checkout investigation',
  mission: 'Investigate checkout failures.', projects: { loja: 'read' as const }, identity: { discord: { identityId: 'existing-identity' } } };
const review = { kind: 'review', reviewId, expectedRevision: 7, definition: bot, proposal: {
  id: proposalId, sessionId: 'ses_normal', callId: 'call_prepare',
  projects: [{ id: 'loja', path: '/repo/loja', label: 'Loja', access: 'read' }],
  identities: [{ id: 'existing-identity', revision: 2, label: 'Checkout identity', kind: 'discord-app' }],
} };
const part: ToolPart = {
  id: 'part_prepare', messageID: 'msg_prepare', sessionID: 'ses_normal', type: 'tool', tool: 'openchamber_bot_setup', callID: 'call_prepare',
  state: { status: 'completed', input: { action: 'setup.prepare' }, time: { start: 1, end: 2 },
    metadata: { openchamber: { ok: true, action: 'setup.prepare' } },
    output: JSON.stringify({ schemaVersion: 1, ok: true, action: 'setup.prepare', data: { proposalId } }) },
};
beforeEach(() => {
  configureRuntimeUrlResolver({ apiBaseUrl: null });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => backgroundResponse(input), originalFetch);
  document.body.replaceChildren();
});
afterAll(() => { globalThis.fetch = originalFetch; dom.restore(); });
const button = (text: string) => {
  const found = [...document.querySelectorAll('button')].find((entry) => entry.textContent === text);
  if (!(found instanceof HTMLButtonElement)) throw new Error(`Missing button ${text}`);
  return found;
};

test('reviews the exact server proposal and creates a bot only after the person clicks Create bot', async () => {
  const calls: { path: string; body: unknown }[] = [];
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (!path.includes('/api/bots/setup/')) return backgroundResponse(input);
    calls.push({ path, body: JSON.parse(String(init?.body)) });
    return Response.json(path.endsWith('/review') ? review : { bot, revision: 8 });
  }, originalFetch);

  await act(async () => root.render(<I18nProvider><BotSetupCard part={part} /></I18nProvider>));
  expect(calls).toEqual([]);
  expect(isBotSetupProposal(part.tool, part.state)).toBe(true);
  await act(async () => button('Review configuration').click());
  expect(document.body.textContent).toContain(bot.name);
  expect(document.body.textContent).toContain(bot.mission);
  expect(document.body.textContent).toContain('Loja');
  expect(document.body.textContent).toContain('Read only');
  expect(document.body.textContent).toContain('Checkout identity');
  expect(document.querySelectorAll('textarea,input')).toHaveLength(0);
  expect(calls).toEqual([{ path: '/api/bots/setup/review', body: { proposalId, sessionId: 'ses_normal', callId: 'call_prepare' } }]);

  await act(async () => button('Create bot').click());

  expect(calls[1]).toEqual({ path: '/api/bots/setup/create', body: { reviewId } });
  expect(document.body.textContent).toContain('Bot created. No work has started.');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test('keeps a stale proposal on screen without automatic approval or retry', async () => {
  let writes = 0;
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
    if (!String(input).includes('/api/bots/setup/')) return backgroundResponse(input);
    if (String(input).endsWith('/review')) return Response.json(review);
    writes += 1;
    return Response.json({ code: 'BOT_DEFINITIONS_CHANGED' }, { status: 409 });
  }, originalFetch);
  await act(async () => root.render(<I18nProvider><BotSetupCard part={part} /></I18nProvider>));
  await act(async () => button('Review configuration').click());

  await act(async () => button('Create bot').click());

  expect(writes).toBe(1);
  expect(document.body.textContent).toContain('The bot list changed. Close this review and review the configuration again.');
  expect(document.body.textContent).toContain(bot.mission);
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
});
