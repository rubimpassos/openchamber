import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { GuestIcon } from '@/components/layout/GuestRailIcon';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { useGuestPages } from '@/hooks/useGuestSurfaces';
import { guestPackageIconSrc, resolveGuestIconName } from '@/lib/guests/icon';
import type { useI18n } from '@/lib/i18n';
import { getRuntimeUrlResolver } from '@/lib/runtime-url';
import { useUIStore } from '@/stores/useUIStore';

export type MobileSessionsFooter = {
  instanceLabel: string | null;
  onOpenInstances?: () => void;
  onOpenSettings: () => void;
  onOpenScheduled: () => void;
  onOpenSuggested: () => void;
  onOpenBots: () => void;
  onOpenArchive: () => void;
  onOpenUsage: () => void;
  onOpenOverview?: () => void;
  onOpenSourceBoard: () => void;
  onOpenUpdate?: () => void;
};

const MOBILE_MENU_ITEM_CLASS = 'min-h-10 items-center justify-between';

export const MobileSessionsMoreMenu = ({ footer, guestPages, t }: {
  footer: MobileSessionsFooter;
  guestPages: ReturnType<typeof useGuestPages>;
  t: ReturnType<typeof useI18n>['t'];
}) => {
  const pageItem = (icon: IconName, label: string, onClick: () => void) => (
    <DropdownMenuItem onClick={onClick} className={MOBILE_MENU_ITEM_CLASS}>
      <span className="flex items-center gap-2">
        <Icon name={icon} className="size-4" />
        {label}
      </span>
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="chip"
          size="sm"
          className="active:text-foreground"
          aria-label={t('sessions.sidebar.header.actions.more')}
          title={t('sessions.sidebar.header.actions.more')}
          style={{ touchAction: 'manipulation' }}
        >
          <Icon name="more" className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {footer.onOpenOverview ? pageItem('compass-3', t('overview.title'), footer.onOpenOverview) : null}
        {pageItem('git-pull-request', t('sourceBoard.title'), footer.onOpenSourceBoard)}
        {pageItem('calendar-schedule', t('sessions.sidebar.header.actions.scheduledTasks'), footer.onOpenScheduled)}
        {pageItem('lightbulb', t('suggestedTasks.sidebar.open'), footer.onOpenSuggested)}
        {pageItem('robot-2', t('bots.title'), footer.onOpenBots)}
        {pageItem('archive', t('sessions.sidebar.nav.archive'), footer.onOpenArchive)}
        {pageItem('bar-chart', t('usageStats.openAction'), footer.onOpenUsage)}
        {guestPages.map((guest) => (
          <DropdownMenuItem key={guest.id} onClick={() => useUIStore.getState().setOpenGuestPage(guest.id)} className={MOBILE_MENU_ITEM_CLASS}>
            <span className="flex min-w-0 items-center gap-2">
              <GuestIcon
                icon={resolveGuestIconName(guest.icon)}
                iconSrc={guestPackageIconSrc(guest.id, guest.icon, getRuntimeUrlResolver().authenticatedAsset)}
                className="size-4 shrink-0"
              />
              <span className="truncate">{guest.pageTitle ?? guest.name}</span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
