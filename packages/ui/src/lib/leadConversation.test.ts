import { describe, expect, test } from 'bun:test';

import type { CompactionMessage, Message, Part, ToolPart } from './opencode/model';
import { leadConversation, nextLeadTurnAt, threadConversation, withLeadStream } from './leadConversation';
import { compareLeadStream, compareThreadStream } from '@/components/chat/column/leadStream';
import { getShownPages } from '@/components/chat/lib/turns/liveActivity';

type Entry = { info: Message; parts: Part[] };

const entry = (info: Message, parts: Part[] = []): Entry => ({ info, parts });
const assistant = (id: string, created: number, parts: Part[] = []): Entry => entry({
  id, sessionID: 'synthetic-session', role: 'assistant', agent: 'lead', providerID: 'fixture', modelID: 'fixture',
  finish: 'stop', time: { created, completed: created + 1 },
}, parts);
const text = (messageID: string, value: string): Part => ({
  id: `${messageID}:text:0`, sessionID: 'synthetic-session', messageID, type: 'text', text: value,
});

describe('lead conversation projection', () => {
  test('shows a background secret prompt in Chat only while it waits, including inside a script', () => {
    const wake = entry({ id: 'wake', sessionID: 'synthetic-session', role: 'synthetic', time: { created: 1 },
      text: 'done', metadata: { source: 'openchamber-session' } });
    const input = { action: 'secret.run', parameters: { program: 'deploy', reason: 'Preview',
      inputs: [{ env: 'PASSWORD', label: 'Password' }] } };
    const secret: ToolPart = { type: 'tool', id: 'secret', tool: 'openchamber_secret', callID: 'ask',
      sessionID: 'synthetic-session', messageID: 'step', state: { status: 'running', input, time: { start: 2 } } };
    const script: ToolPart = { ...secret, tool: 'execute', id: 'script', callID: 'outer',
      state: { status: 'running', input: {}, time: { start: 2 }, metadata: { toolCalls: [
        { tool: 'search', status: 'completed' },
        { tool: secret.tool, input, status: 'running', metadata: { openchamberCallID: 'ask' } },
      ] } } };
    const same = compareLeadStream('step', true);
    for (const part of [secret, script]) {
      const privateParts = [text('step', 'internal')];
      const parts = [...privateParts, part];
      const step = assistant('step', 2, parts);
      const chat = leadConversation([wake, step], undefined, undefined, 'step');
      const visible = chat.messages.flatMap((message) => message.parts);
      expect(visible.map((card) => card.type === 'tool' && [card.tool, card.callID, card.messageID]))
        .toEqual([[secret.tool, 'ask', 'step']]);
      expect(getShownPages(chat.messages)).toHaveLength(1);
      const before = { step: privateParts };
      const waiting = { step: parts };
      const done = { step: [{ ...part, state: { status: 'completed', input, output: '', time: { start: 2, end: 3 } } } satisfies ToolPart] };
      expect(same(before, waiting, before)).toBe(false);
      expect(same(waiting, done, waiting)).toBe(false);
      expect(withLeadStream(chat, done.step).messages).toEqual([]);
      expect(withLeadStream(leadConversation([wake, assistant('step', 2)], undefined, undefined, 'step'), parts).messages).toEqual(chat.messages);
    }
  });

  test('keeps ordered compaction notices without exposing unpublished background replies', () => {
    const human = entry({ id: 'human', sessionID: 'synthetic-session', role: 'user', time: { created: 1 } });
    const direct = assistant('direct', 2, [text('direct', 'Visible direct reply')]);
    const running: Entry = entry({
      id: 'running', sessionID: 'synthetic-session', role: 'compaction', time: { created: 4 },
      status: 'running', reason: 'auto', summary: 'Synthetic summary in progress',
      model: { providerID: 'fixture', id: 'summary-model' },
    } satisfies CompactionMessage);
    const background = entry({
      id: 'background', sessionID: 'synthetic-session', role: 'synthetic', time: { created: 5 },
      text: 'Synthetic background report', metadata: { source: 'openchamber-session' },
    });
    const unpublished = assistant('unpublished', 6, [text('unpublished', 'Private background reply')]);
    const completed: Entry = entry({
      id: 'completed', sessionID: 'synthetic-session', role: 'compaction', time: { created: 8 },
      status: 'completed', reason: 'manual', summary: 'Synthetic completed summary',
      model: { providerID: 'fixture', id: 'summary-model' },
    } satisfies CompactionMessage);
    const published = assistant('published', 9, [text('published', 'Published background reply')]);
    const failed: Entry = entry({
      id: 'failed', sessionID: 'synthetic-session', role: 'compaction', time: { created: 11 },
      status: 'failed', reason: 'auto', summary: '',
      error: { type: 'aborted', message: 'Synthetic failure' },
    } satisfies CompactionMessage);

    const projection = leadConversation(
      [human, direct, running, background, unpublished, completed, published, failed],
      { published: true },
    );

    expect(projection.messages.map(({ info }) => info.id)).toEqual([
      'human', 'direct', 'running', 'completed', 'published:published', 'published', 'failed',
    ]);
    expect(projection.messages).not.toContain(unpublished);
    const compactions = projection.messages.filter(
      (item): item is { info: CompactionMessage; parts: Part[] } => item.info.role === 'compaction',
    );
    expect(compactions).toEqual([running, completed, failed]);
    expect(compactions.map(({ info }) => ({
      status: info.status, reason: info.reason, summary: info.summary, model: info.model, error: info.error,
    }))).toEqual([
      {
        status: 'running', reason: 'auto', summary: 'Synthetic summary in progress',
        model: { providerID: 'fixture', id: 'summary-model' }, error: undefined,
      },
      {
        status: 'completed', reason: 'manual', summary: 'Synthetic completed summary',
        model: { providerID: 'fixture', id: 'summary-model' }, error: undefined,
      },
      {
        status: 'failed', reason: 'auto', summary: '', model: undefined,
        error: { type: 'aborted', message: 'Synthetic failure' },
      },
    ]);
  });
});

describe('thread conversation projection', () => {
  const user = (id: string, created: number) => entry({ id, sessionID: 'synthetic-session', role: 'user', time: { created } }, [text(id, id)]);
  const tool = (messageID: string): ToolPart => ({
    id: `${messageID}:tool`, sessionID: 'synthetic-session', messageID, type: 'tool', tool: 'read', callID: messageID,
    state: { status: 'completed', input: {}, output: '', time: { start: 1, end: 2 }, metadata: {} },
  });
  const shown = (chat: ReturnType<typeof threadConversation>) => chat.messages.map(({ parts }) => (
    parts.map((part) => part.type === 'text' ? part.text : part.type).join()
  ));

  test('keeps each prompt and the last thing said after it, without tools', () => {
    const records = [
      user('first', 1), assistant('a', 2, [text('a', 'looking'), tool('a')]), assistant('b', 3, [tool('b')]), assistant('c', 4, [text('c', 'found it')]),
      user('second', 5), assistant('d', 6, [text('d', 'fixing'), tool('d')]),
    ];
    expect(shown(threadConversation(records))).toEqual(['first', 'found it', 'second', 'fixing']);
  });

  test('a streaming step replaces the previous one once it says something', () => {
    const step = assistant('b', 3);
    const chat = threadConversation([user('first', 1), assistant('a', 2, [text('a', 'looking')]), step], 'b');
    expect(shown(withLeadStream(chat, [tool('b')]))).toEqual(['first', 'looking']);
    expect(shown(withLeadStream(chat, [text('b', 'found it'), tool('b')]))).toEqual(['first', 'found it']);
  });

  test('a thread redraws for new text, not for the tool calls it leaves out', () => {
    const same = compareThreadStream('step');
    const tool = (output: string): ToolPart => ({ type: 'tool', id: 'read', tool: 'read', callID: 'read', sessionID: 'synthetic-session', messageID: 'step',
      state: { status: 'completed', input: {}, output, time: { start: 1, end: 2 } } });
    const shown = text('step', 'Done');
    const before = { step: [shown, tool('a')] };
    expect(same(before, { step: [shown, tool('b')] }, before)).toBe(true);
    expect(same(before, { step: [text('step', 'Done.'), tool('a')] }, before)).toBe(false);
  });

  test('a lead turn ends at the next one Chat shows, a page in an unpublished background reply included', () => {
    const wake: Message = { id: 'wake', sessionID: 'synthetic-session', role: 'synthetic', time: { created: 10 }, text: 'done', metadata: { source: 'openchamber-session' } };
    const messages = [entry({ id: 'u', sessionID: 'synthetic-session', role: 'user', time: { created: 1 } }).info, assistant('a', 2).info, wake, assistant('quiet', 11).info, assistant('page', 12).info];
    const page: ToolPart = { type: 'tool', id: 'page', tool: 'openchamber_render', callID: 'page', sessionID: 'synthetic-session', messageID: 'page',
      state: { status: 'completed', input: { html: '<p>x</p>' }, output: '', metadata: { openchamber: { ok: true } }, time: { start: 12, end: 13 } } };
    const partsOf = (id: string) => (id === 'page' ? [page] : []);
    expect(nextLeadTurnAt(messages, 1, undefined, partsOf)).toBe(12);
    expect(nextLeadTurnAt(messages, 1, { quiet: true }, partsOf)).toBe(11);
    expect(nextLeadTurnAt(messages, 12, undefined, partsOf)).toBe(Number.POSITIVE_INFINITY);
  });
});
