import React from 'react';
import { GUEST_STATUS_SECTION_HEIGHT_DEFAULT, clampStatusSectionHeight, type GuestStatusSummaryItem } from '@openchamber/sdk';

import { Icon } from '@/components/icon/Icon';
import { GuestIcon } from '@/components/layout/GuestRailIcon';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { guestPackageIconSrc, isGuestIconName, resolveGuestIconName } from '@/lib/guests/icon';
import { useI18n } from '@/lib/i18n';
import type { InstalledGuest } from '@/lib/guests/types';
import { getRuntimeUrlResolver } from '@/lib/runtime-url';
import { pluginModeFromId } from '@/lib/surfaces/modes';
import type { GuestStatusControlBinding } from '@/lib/guests/status-controls';
import { useUIStore } from '@/stores/useUIStore';
import { WorkStatusCollapsibleSection } from './WorkStatusPrimitives';
import { StatusHeaderControls } from './StatusHeaderControls';
import { GuestStatusViewBody } from './WorkStatusGuestView';
import { useReportWorkStatusPresence } from './presenceContext';
import { extensionSectionId } from './sections';
import { LazyPluginPaneWithOwnFallback } from '@/components/layout/LazyPluginPane';

const rememberedHeights = new Map<string, number>();

const SUMMARY_TONE_COLOR = {
  muted: undefined,
  info: 'var(--status-info)',
  success: 'var(--status-success)',
  warning: 'var(--status-warning)',
  error: 'var(--status-error)',
} satisfies Record<NonNullable<GuestStatusSummaryItem['tone']>, string | undefined>;

/** The guest's header readouts: an icon for what is counted, then the value. Unknown icon names draw text only. */
const StatusSummary: React.FC<{ items: GuestStatusSummaryItem[] }> = ({ items }) => (
  <span data-guest-status-summary className="inline-flex items-center gap-2.5">
    {items.map((item, index) => (
      <span
        // The guest sends a whole list each time; position is its identity.
        key={index}
        title={item.label}
        aria-label={item.label}
        className="inline-flex items-center gap-1"
        style={item.tone ? { color: SUMMARY_TONE_COLOR[item.tone] } : undefined}
      >
        {item.icon && isGuestIconName(item.icon) ? <Icon name={item.icon} className="size-3.5 shrink-0" aria-hidden /> : null}
        <span>{item.text}</span>
      </span>
    ))}
  </span>
);

const sameSummary = (left: GuestStatusSummaryItem[], right: GuestStatusSummaryItem[]): boolean => (
  JSON.stringify(left) === JSON.stringify(right)
);

type SectionProps = {
  guest: InstalledGuest;
  directory: string | null;
  sessionId: string | null;
};

export const WorkStatusExtensionSection: React.FC<SectionProps> = (props) => {
  const { guest, directory, sessionId } = props;
  const sectionId = extensionSectionId(guest.id);
  const visible = !guest.statusRequiresProject || Boolean(directory);
  useReportWorkStatusPresence(sectionId, visible);
  if (!visible) return null;
  const sourceKey = guest.statusSource
    ? JSON.stringify([guest.id, guest.storageId, guest.version, guest.revision, guest.statusSource.path, directory, sessionId])
    : undefined;
  return <ExtensionSectionContent key={sourceKey} {...props} sectionId={sectionId} />;
};

const ExtensionSectionContent: React.FC<SectionProps & { sectionId: string }> = ({ guest, directory, sessionId, sectionId }) => {
  const { t } = useI18n();
  const defaultExpanded = guest.statusDefaultExpanded ?? true;
  const expanded = useUIStore(React.useCallback(
    (state) => state.workStatusExpandedSections[sectionId] ?? (guest.statusDefaultExpanded ?? true),
    [guest.statusDefaultExpanded, sectionId],
  ));
  const heightKey = `${guest.id}@${guest.version ?? ''}`;
  const [height, setHeight] = React.useState(() => (
    rememberedHeights.get(heightKey) ?? clampStatusSectionHeight(guest.statusHeight ?? GUEST_STATUS_SECTION_HEIGHT_DEFAULT)
  ));
  const handleResize = React.useCallback((next: number) => {
    const clamped = clampStatusSectionHeight(next);
    rememberedHeights.set(heightKey, clamped);
    setHeight((current) => (current === clamped ? current : clamped));
  }, [heightKey]);
  const iconSrc = guestPackageIconSrc(guest.id, guest.icon, getRuntimeUrlResolver().authenticatedAsset);
  const [statusControls, setStatusControls] = React.useState<GuestStatusControlBinding | null>(null);
  const keepAlive = guest.statusKeepAlive === true;
  const summaryScope = JSON.stringify([guest.id, guest.storageId, guest.version, guest.revision, guest.statusSource?.path ?? guest.statusEntry ?? null, directory, sessionId]);
  const [summaryState, setSummaryState] = React.useState<{ scope: string; text: string | undefined }>({ scope: summaryScope, text: undefined });
  if (summaryState.scope !== summaryScope) {
    setSummaryState({ scope: summaryScope, text: undefined });
  }
  const summary = summaryState.scope === summaryScope ? summaryState.text : undefined;
  const rememberSummary = React.useCallback((text: string | undefined) => {
    if (keepAlive || (useUIStore.getState().workStatusExpandedSections[sectionId] ?? defaultExpanded)) {
      setSummaryState((current) => (
        current.scope === summaryScope && current.text === text
          ? current
          : { scope: summaryScope, text }
      ));
    }
  }, [defaultExpanded, keepAlive, sectionId, summaryScope]);
  const actionLayout = statusControls && statusControls.controls.length >= 3 ? 'below' : 'inline';
  const [summaryItems, setSummaryItems] = React.useState<GuestStatusSummaryItem[]>([]);
  const handleSummaryItems = React.useCallback((items: GuestStatusSummaryItem[]) => {
    setSummaryItems((current) => (sameSummary(current, items) ? current : items));
  }, []);

  const body = (
    <div
      data-guest-status-frame
      className={expanded ? undefined : 'h-0 overflow-hidden'}
      inert={!expanded || undefined}
      aria-hidden={!expanded || undefined}
    >
      {guest.statusSource ? (
        <div data-guest-status-body={guest.id}>
          <ErrorBoundary fallback={<div className="px-1 text-xs text-muted-foreground">{t('contextPanel.plugin.loadFailed')}</div>}>
            <GuestStatusViewBody
              guestId={guest.id}
              source={guest.statusSource}
              directory={directory}
              sessionId={sessionId}
              onStatusControls={setStatusControls}
              onSummary={rememberSummary}
            />
          </ErrorBoundary>
        </div>
      ) : (
        <div data-guest-status-body={guest.id} className="mx-1 overflow-hidden rounded-md" style={{ height }}>
          <ErrorBoundary fallback={<div className="px-1 text-xs text-muted-foreground">{t('contextPanel.plugin.loadFailed')}</div>}>
            <React.Suspense fallback={null}>
              <LazyPluginPaneWithOwnFallback
                mode={pluginModeFromId(guest.id)}
                surface="status"
                item={null}
                onResize={handleResize}
                statusDirectory={directory}
                statusSessionId={sessionId}
                onStatusControls={setStatusControls}
                onStatusSummary={rememberSummary}
                onStatusSummaryItems={handleSummaryItems}
              />
            </React.Suspense>
          </ErrorBoundary>
        </div>
      )}
    </div>
  );

  return (
    <WorkStatusCollapsibleSection
      id={sectionId}
      title={guest.statusTitle ?? guest.name}
      iconNode={<GuestIcon icon={resolveGuestIconName(guest.icon)} iconSrc={iconSrc} className="size-[0.8125rem] shrink-0 text-muted-foreground" />}
      defaultExpanded={guest.statusDefaultExpanded ?? true}
      summary={summaryItems.length > 0 ? <StatusSummary items={summaryItems} /> : expanded ? undefined : summary}
      actionLayout={actionLayout}
      action={expanded && statusControls ? (
        <StatusHeaderControls
          controls={statusControls.controls}
          layout={actionLayout}
          onActivate={(id, value) => statusControls.dispatch(value === undefined ? { id } : { id, value })}
        />
      ) : undefined}
      collapsedContent={keepAlive ? body : undefined}
    >
      {body}
    </WorkStatusCollapsibleSection>
  );
};
