import React from 'react';
import { useCopyMessageLink } from '@/components/chat/message/useCopyMessageLink';
import { Icon } from '@/components/icon/Icon';
import { openSessionInSidePanel } from '@/components/session/sessionSidePanel';
import { Button } from '@/components/ui/button';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import type { useBotSidebarActions } from '@/hooks/useBotsSidebar';
import { useI18n } from '@/lib/i18n';
import type { BotWorkItem } from '@/lib/botsApi';

export function BotChatMenu({ sessionId, directory, title, takeOver, openWorker, actions, mobile = false, row }: {
  readonly sessionId: string | undefined;
  readonly directory?: string | null | undefined;
  readonly title?: string | undefined;
  readonly takeOver?: BotWorkItem | undefined;
  readonly openWorker?: (() => void) | undefined;
  readonly actions: ReturnType<typeof useBotSidebarActions>;
  readonly mobile?: boolean;
  readonly row: React.ReactElement;
}) {
  const { t } = useI18n();
  const [confirm, setConfirm] = React.useState(false);
  const copy = useCopyMessageLink(sessionId);
  const failure = takeOver ? actions.takeOverFailure(takeOver) : null;
  if (!copy && !takeOver && !openWorker) return row;
  const items = (Item: typeof ContextMenuItem | typeof DropdownMenuItem) => <>
    {openWorker ? <Item onClick={openWorker}>{t('bots.panel.openWorker')}</Item> : null}
    {!mobile && sessionId && directory && title ? <Item onClick={() => openSessionInSidePanel(sessionId, directory, title)}>{t('sessions.sidebar.session.menu.openInSidePanel')}</Item> : null}
    {copy ? <Item onClick={copy}>{t('sessions.sidebar.session.menu.copyLink')}</Item> : null}
    {takeOver ? <Item onClick={() => setConfirm(true)}>{t('bots.panel.takeOver')}</Item> : null}
  </>;
  const drop = <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button size={mobile ? 'sm' : 'xs'} variant="ghost" className="shrink-0" aria-label={t('header.sessionActions.openAria')}>
        <Icon name="more" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">{items(DropdownMenuItem)}</DropdownMenuContent>
  </DropdownMenu>;
  return <>
    {mobile ? <div className="flex min-w-0 items-center">{row}{drop}</div> :
      <ContextMenu>
        <ContextMenuTrigger render={<div className="flex min-w-0 items-center" />}>{row}{drop}</ContextMenuTrigger>
        <ContextMenuContent>{items(ContextMenuItem)}</ContextMenuContent>
      </ContextMenu>}
    {takeOver ? <Dialog open={confirm} onOpenChange={setConfirm}>
      <DialogContent>
        <DialogTitle>{t('bots.panel.takeOver')}</DialogTitle>
        <DialogDescription>{t('bots.panel.takeOver.confirm')}</DialogDescription>
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>{t('settings.common.actions.cancel')}</Button>
          <Button size="sm" variant="destructive" disabled={actions.takingOver} onClick={() => void actions.takeOver(takeOver, () => setConfirm(false))}>{t('bots.panel.takeOver')}</Button>
        </div>
        {failure ? <div role="alert">{t(failure)}</div> : null}
      </DialogContent>
    </Dialog> : null}
  </>;
}
