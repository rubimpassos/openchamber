import type React from 'react';
import { SortableTabsStrip } from '@/components/ui/sortable-tabs-strip';
import { useI18n, type I18nKey } from '@/lib/i18n';

const TABS = {
  general: 'settings.projects.tab.general',
  tools: 'settings.mcp.protectedPage.tools',
  advanced: 'settings.mcp.page.advanced.title',
} as const satisfies Record<string, I18nKey>;
export type McpDetailTab = keyof typeof TABS;

const isTab = (id: string): id is McpDetailTab => Object.hasOwn(TABS, id);

export const McpDetailTabs: React.FC<{ readonly active: McpDetailTab; readonly onSelect: (tab: McpDetailTab) => void; readonly tools: boolean }> = ({ active, onSelect, tools }) => {
  const { t } = useI18n();
  return (
    <div className="mb-8">
      <SortableTabsStrip
        items={Object.entries(TABS).filter(([id]) => id !== 'tools' || tools).map(([id, key]) => ({ id, label: t(key) }))}
        activeId={active}
        onSelect={(id) => { if (isTab(id)) onSelect(id); }}
        layoutMode="scrollable"
        intrinsicWidth
        variant="active-pill"
        pillSize="form"
        className="h-8 max-w-full"
      />
    </div>
  );
};
