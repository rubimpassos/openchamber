import { expect, test } from 'bun:test';

import type { ToolPart, ToolState } from '@/lib/opencode/model';
import { sentPrompts } from './sentPrompts';

const call = (id: string, state: ToolState): ToolPart => ({ id, sessionID: 'ses_lead', messageID: 'msg_1', type: 'tool', callID: id, tool: 'openchamber', state });
const time = { start: 1, end: 2 };
const send = (sessionId: string, prompt: string) => ({ action: 'session.send', parameters: { sessionId, prompt } });

test('messages are grouped by the session they went to, and failed sends are left out', () => {
  const sent = sentPrompts([
    call('a', { status: 'completed', input: send('ses_a', 'first'), output: '', time }),
    call('b', { status: 'completed', input: send('ses_b', 'other'), output: '', time }),
    call('c', { status: 'completed', input: send('ses_a', ' second '), output: '', time }),
    call('d', { status: 'error', input: send('ses_a', 'never arrived'), error: 'failed', time }),
    call('e', { status: 'completed', input: { action: 'session.create', parameters: { prompt: 'new' } }, output: '', time }),
  ]);
  expect([...sent]).toEqual([['ses_a', ['first', 'second']], ['ses_b', ['other']]]);
});
