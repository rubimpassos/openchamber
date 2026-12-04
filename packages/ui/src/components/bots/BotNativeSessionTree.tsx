import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { CollapsedActivityIndicator } from '@/components/session/sidebar/sessions/collapsedActivityIndicator';
import { useCollapsedSessionActivityState } from '@/components/session/sidebar/sessions/collapsedActivityState';
import type { SessionNode } from '@/components/session/sidebar/types';
import { Button } from '@/components/ui/button';
import { FileTreeChevron } from '@/components/views/files/FileTreeRowParts';
import { botTitleClass, type useBotSidebarActions } from '@/hooks/useBotsSidebar';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { BotChatMenu } from './BotChatMenu';

type Props = {
  readonly node: SessionNode;
  readonly actions: ReturnType<typeof useBotSidebarActions>;
  readonly inset: (depth: number) => string | number;
  readonly mobile?: boolean | undefined;
  readonly depth?: number;
};

export function BotNativeSessionTree({ node, actions, inset, mobile, depth = 1 }: Props) {
  const { t } = useI18n();
  const [expanded, setExpanded] = React.useState(false);
  const nodes = React.useMemo(() => [node], [node]);
  const state = useCollapsedSessionActivityState({ nodes });
  const { session, children } = node;
  const title = session.title || t('bots.context.conversation');
  const target = { sessionId: session.id, directory: session.directory };
  const selected = useSessionUIStore((store) => store.currentSessionId === session.id);
  const slot = cn('shrink-0', mobile ? 'size-9' : 'size-6');
  return <>
    <div data-bot-native-row={session.id} className="flex min-w-0 items-center" style={{ paddingInlineStart: inset(depth) }}>
      {children.length > 0 ? <Button
        variant="ghost" size={mobile ? 'sm' : 'xs'} className={slot}
        aria-label={t(expanded ? 'sessions.sidebar.session.subsessions.collapse' : 'sessions.sidebar.session.subsessions.expand')}
        aria-expanded={expanded} onClick={() => setExpanded((current) => !current)}
      ><FileTreeChevron expanded={expanded} /></Button> : <span aria-hidden="true" className={cn(slot, 'inline-flex items-center justify-center text-muted-foreground')}>
        <Icon name={depth === 1 ? 'chat-4' : 'git-branch'} className="size-3.5" />
      </span>}
      <div className="min-w-0 flex-1">
        <BotChatMenu mobile={mobile === true} sessionId={session.id} directory={session.directory} title={title} actions={actions}
          row={<button type="button" data-bot-chat={session.id} data-bot-native-activity={state ?? undefined} aria-current={selected ? 'page' : undefined}
            className={cn('flex w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 text-start focus-visible:bg-interactive-hover',
              mobile ? 'min-h-11' : 'min-h-7', selected ? 'oc-selected' : 'hover:bg-interactive-hover/60')}
            onClick={() => actions.openChat(target)}
            onPointerDown={(event) => { if (event.button === 0 && !selected && !mobile) actions.prefetch(target); }}
          >
            <span dir="auto" className={cn('oc-ui-start-align min-w-0 flex-1 truncate typography-ui-label',
              botTitleClass({ selected, needsYou: state === 'form' || state === 'permission', working: state === 'active' }))}>{title}</span>
            {state ? <CollapsedActivityIndicator state={state} /> : null}
          </button>}
        />
      </div>
    </div>
    {expanded ? children.map((child) => <BotNativeSessionTree key={child.session.id} node={child} depth={depth + 1}
      actions={actions} inset={inset} mobile={mobile} />) : null}
  </>;
}
