import React from 'react';

import { getFullText } from '@/components/chat/lib/messagePreview';
import { leadInput } from '@/lib/leadConversation';
import type { Message } from '@/lib/opencode/model';
import { isUnechoedOptimistic } from '@/sync/optimistic';
import { useDirectorySync, useSessionMessagesSelector } from '@/sync/sync-context';

type Typed = { id: string; state: 'sending' | 'waiting' | 'delivered' };
const NO_MESSAGE: Typed = { id: '', state: 'delivered' };
const sameMessage = (left: Typed, right: Typed) => left.id === right.id && left.state === right.state;
const lastTyped = (messages: Message[]): Typed => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== 'user' || leadInput(message) !== 'human') continue;
    return { id: message.id, state: isUnechoedOptimistic(message) ? 'sending' : message.pending ? 'waiting' : 'delivered' };
  }
  return NO_MESSAGE;
};

export function useTypedMessage(sessionId: string, directory: string, listening: boolean, onTyped: (text: string) => void): void {
  const last = useSessionMessagesSelector(sessionId, directory, lastTyped, sameMessage);
  const text = useDirectorySync(React.useCallback((state) => (last.id ? getFullText(state.part[last.id] ?? []) : ''), [last.id]), directory);
  const sent = React.useRef<string | null>(null);
  const latest = React.useRef({ listening, onTyped });
  React.useLayoutEffect(() => { latest.current = { listening, onTyped }; });
  React.useEffect(() => {
    if (last.state === 'sending') {
      sent.current = latest.current.listening ? last.id : null;
      return;
    }
    if (last.state === 'waiting' || sent.current !== last.id || !text.trim()) return;
    sent.current = null;
    latest.current.onTyped(text);
  }, [last, text]);
}
