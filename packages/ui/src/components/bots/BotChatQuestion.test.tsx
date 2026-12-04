import { afterAll, expect, test } from 'bun:test';
import { flushSync } from 'react-dom';
import { z } from 'zod';
import { botItem, configuredBot } from '@/lib/bots/bots.fixture';
import {
  SCOPE, appears, conversationSession, installRetainedPageStand, loadRetainedPageApp, reportOutstanding,
} from '@/components/chat/message/parts/retainedPage.fixture';

const stand = installRetainedPageStand();
const { BotChatQuestion } = await import('./BotChatQuestion');
const { BotChatIdentity } = await import('./BotChatIdentity');
const app = await loadRetainedPageApp();
afterAll(async () => { await stand.restore(); });

test('shows the identity of the bot that owns the open chat', async () => {
  const session = conversationSession(true);
  const bot = configuredBot();
  app.openSession(session);
  stand.serve((url) => url.pathname === '/api/bots' ? Response.json({ revision: 1, definitions: [bot], presets: [] }) : undefined);
  const view = app.mount(<BotChatIdentity sessionId={session.id} directory="/repo" />);
  try {
    const identity = await appears('the bot identity', () => view.host.querySelector(`[data-bot-chat-identity="${bot.id}"]`));
    expect(identity.textContent).toContain(bot.name);
  } finally {
    view.unmount();
    reportOutstanding();
  }
});

test('submits the coordinator question from the conversation without invoking a model or page', async () => {
  const session = conversationSession(true);
  const itemPath = `/api/projects/${SCOPE.projectId}/bots/items/${SCOPE.itemId}`;
  const item = botItem({ id: SCOPE.itemId, state: 'waiting-answer', conversation: { sessionId: session.id, directory: '/repo', createdAt: 1 } });
  const question = 'Should the filter be preserved?';
  const detail = { item, reports: {}, snapshot: null, sessionDirectories: {}, questionKey: 'question-one', questions: [question] };
  let submitted: unknown;
  app.openSession(session);
  stand.serve((url, init) => {
    if (url.pathname === itemPath) return Response.json(detail);
    if (url.pathname === `${itemPath}/answer`) {
      submitted = JSON.parse(String(init?.body));
      return Response.json({ ...detail, item: { ...item, state: 'done' }, questionKey: undefined, questions: undefined });
    }
    return undefined;
  });
  const view = app.mount(<BotChatQuestion sessionId={session.id} directory="/repo" />);
  try {
    const input = await appears('the coordinator question', () => view.host.querySelector('textarea'));
    expect(view.host.textContent).toContain(question);

    flushSync(() => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      if (!setValue) throw new Error('Textarea value setter unavailable');
      setValue.call(input, 'Keep the filter.');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const form = input.closest('form');
    if (!form) throw new Error('The coordinator question has no form');
    flushSync(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    await appears('the answer settling', () => view.host.querySelector('form') === null ? view.host : null);

    expect(submitted).toMatchObject({ text: 'Keep the filter.', questionKey: detail.questionKey });
    expect(z.object({ eventId: z.string() }).safeParse(submitted).success).toBe(true);
  } finally {
    view.unmount();
    reportOutstanding();
  }
});
