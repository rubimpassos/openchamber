import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import type { Message, Part, ToolPart } from '@/lib/opencode/model';
import { openSessionLink } from '@/lib/router/openSessionFromRoute';
import { cn } from '@/lib/utils';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useSessionMessagesSelector, useSessionPartsForMessages } from '@/sync/sync-context';
import { sentPrompts } from './sentPrompts';
import { startedBetween } from './threadGroups';

const isTool = (part: Part): part is ToolPart => part.type === 'tool';
type PartsById = Record<string, Part[]>;
const sameTools = (_shown: PartsById, next: PartsById, lastRead: PartsById) => Object.keys(next).every((id) => {
  const before = lastRead[id].filter(isTool);
  const after = next[id].filter(isTool);
  return before.length === after.length && before.every((part, index) => part === after[index]);
});

const SentTo: React.FC<{ sessionId: string; prompts: readonly string[] }> = ({ sessionId, prompts }) => {
  const { t } = useI18n();
  const [open, setOpen] = React.useState(false);
  const known = useGlobalSessionsStore((state) => state.entityById.get(sessionId)?.title);
  const title = known || t('chat.toolPart.openchamber.session.untitled');
  return (
    <div className="flex max-w-full min-w-0 flex-col items-start gap-1.5" data-sent-messages={sessionId}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex min-w-0 max-w-full items-center gap-1 typography-meta text-muted-foreground transition-colors hover:text-foreground">
        <bdi className="truncate">{prompts.length === 1 ? t('chat.threads.sentTo', { title }) : t('chat.threads.messagesTo', { count: prompts.length, title })}</bdi>
        <Icon name="arrow-right-s" className={cn('size-3.5 shrink-0 transition-transform rtl:-scale-x-100', open && 'rotate-90 rtl:rotate-90')} />
      </button>
      {open ? (
        <div className="flex max-h-72 w-full min-w-0 flex-col gap-2 overflow-y-auto rounded-xl bg-[var(--surface-subtle)] px-3.5 py-2.5 typography-meta text-foreground">
          {prompts.map((prompt, index) => <p key={index} dir="auto" className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{prompt}</p>)}
          <button type="button" className="self-start text-muted-foreground hover:text-foreground hover:underline" onClick={() => void openSessionLink(sessionId, null)}>
            {t('chat.toolPart.openchamber.open.session')}
          </button>
        </div>
      ) : null}
    </div>
  );
};

export const SentMessages: React.FC<{ leadId: string; directory: string; from: number; to: number }> = ({ leadId, directory, from, to }) => {
  const joined = useSessionMessagesSelector(leadId, directory, React.useCallback((messages: Message[]) => messages
    .filter((message) => message.role === 'assistant' && startedBetween(message.time.created, from, to))
    .map((message) => message.id).join('\n'), [from, to]));
  const ids = React.useMemo(() => (joined ? joined.split('\n') : []), [joined]);
  const parts = useSessionPartsForMessages(ids, directory, sameTools);
  const sent = React.useMemo(() => sentPrompts(ids.flatMap((id) => (parts[id] ?? []).filter(isTool))), [ids, parts]);
  return [...sent].map(([sessionId, prompts]) => <SentTo key={sessionId} sessionId={sessionId} prompts={prompts} />);
};
