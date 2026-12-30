import React from 'react';
import { SettingsChipGroup, SettingsGroupTitle, SettingsSection, SETTINGS_HELPER_CLASS } from '@/components/sections/shared/SettingsSection';
import { ProjectSelect } from '@/components/sections/shared/ProjectSelect';
import { GLOBAL_TARGET } from '@/components/sections/shared/projectTarget';
import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import type { useMcpTools } from '@/hooks/useMcpTools';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { rankByQuery } from '@/lib/search/fuzzySearch';
import type { McpServerState } from './mcpServerState';
import { MCP_TOOL_EFFECTS, type McpTool, type McpToolEffect } from './mcpTools';

const EFFECTS = {
  allow: { icon: 'check', label: 'mcpToolPermissions.allow', tone: 'text-[var(--status-success-text)]' },
  ask: { icon: 'hand', label: 'mcpToolPermissions.ask', tone: 'text-[var(--status-warning-text)]' },
  deny: { icon: 'forbid-2', label: 'settings.mcp.tools.block', tone: 'text-[var(--status-error-text)]' },
} as const satisfies Record<McpToolEffect, { icon: IconName; label: I18nKey; tone: string }>;

const GROUPS = [
  { readOnly: true, label: 'settings.mcp.tools.readOnly' },
  { readOnly: false, label: 'settings.mcp.tools.changes' },
] as const satisfies readonly { readOnly: boolean; label: I18nKey }[];

const unlistedReason = (state: McpServerState): I18nKey | null => {
  if (state === 'needs_sign_in') return 'settings.mcp.tools.signIn';
  if (state === 'off' || state === 'off_here') return 'settings.mcp.tools.off';
  return state === 'needs_credential' || state === 'failed' || state === 'blocked' ? 'settings.mcp.tools.failed' : null;
};

const PermissionControl: React.FC<{ readonly label: string; readonly value: McpToolEffect | 'mixed'; readonly onChange: (effect: McpToolEffect) => void }> = ({ label, value, onChange }) => {
  const { t } = useI18n();
  return (
    <SettingsChipGroup<McpToolEffect | 'mixed'>
      aria-label={label}
      className="shrink-0 flex-nowrap"
      value={value}
      onChange={(next) => { if (next !== 'mixed') onChange(next); }}
      options={MCP_TOOL_EFFECTS.map((effect) => ({
        value: effect,
        label: <><Icon name={EFFECTS[effect].icon} className="size-4" aria-hidden /><span className="sr-only">{t(EFFECTS[effect].label)}</span></>,
        tooltip: t(EFFECTS[effect].label),
        selectedClassName: `oc-raised bg-[var(--surface-background)] dark:bg-[var(--surface-elevated)] ${EFFECTS[effect].tone}`,
      }))}
    />
  );
};

const sharedEffect = (tools: readonly McpTool[]): McpToolEffect | 'mixed' =>
  tools.every(({ effect }) => effect === tools[0].effect) ? tools[0].effect : 'mixed';

type Props = {
  readonly server: string;
  readonly catalog: ReturnType<typeof useMcpTools>;
};

export const McpToolsSection: React.FC<Props> = ({ server, catalog }) => {
  const { t } = useI18n();
  const [query, setQuery] = React.useState('');
  const { kind, state, tools, save, reload, target, setTarget, projects, offersGlobal } = catalog;
  const targetField = projects.length + Number(offersGlobal) > 1 ? (
    <ProjectSelect className="w-56 max-w-full shrink-0" value={target} onChange={setTarget} projects={projects} offersGlobal={offersGlobal} label={t('settings.mcp.tools.target')} />
  ) : null;

  if (tools.length === 0) {
    const reason = unlistedReason(state) ?? (kind === 'loading' || (kind === 'ready' && state === 'connecting') ? 'settings.mcp.tools.loading'
      : kind === 'failed' ? 'settings.mcp.tools.loadFailed'
        : kind === 'external' ? 'settings.mcp.tools.external'
          : state === 'connected' ? 'settings.mcp.tools.none' : 'settings.mcp.tools.failed');
    return (
      <SettingsSection settingsItem="mcp.tools" contentClassName="flex flex-wrap items-center gap-3">
        {targetField ? <div className="w-full">{targetField}</div> : null}
        {reason === 'settings.mcp.tools.loading' ? <Spinner className="size-4 text-muted-foreground" /> : null}
        <p role="status" className={SETTINGS_HELPER_CLASS}>{t(reason)}</p>
        {reason === 'settings.mcp.tools.loadFailed' ? <Button size="sm" variant="outline" onClick={reload}>{t('settings.providers.page.actions.tryAgain')}</Button> : null}
      </SettingsSection>
    );
  }

  const searching = query.trim().length > 0;
  const shown = rankByQuery([...tools], query, (tool) => [tool.name, tool.description]);
  return (
    <SettingsSection settingsItem="mcp.tools" contentClassName="space-y-6">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {targetField}
          <Input className="min-w-40 flex-1" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('settings.mcp.tools.search')} aria-label={t('settings.mcp.tools.search')} />
        </div>
        <p className={SETTINGS_HELPER_CLASS}>{t(target === GLOBAL_TARGET ? 'settings.mcp.tools.help' : 'settings.mcp.tools.helpProject')}</p>
      </div>
      {shown.length === 0 ? <p className={SETTINGS_HELPER_CLASS}>{t('settings.mcp.tools.noMatches', { query: query.trim() })}</p> : null}
      {GROUPS.map(({ readOnly, label }) => {
        const group = shown.filter((tool) => tool.readOnly === readOnly);
        if (group.length === 0) return null;
        const title = t(label);
        return (
          <div key={label}>
            <div className="flex min-h-8 items-center justify-between gap-4 border-b border-edge pb-2">
              <SettingsGroupTitle className="min-w-0">{title}<span className="ms-1.5 font-normal text-muted-foreground tabular-nums">{group.length}</span></SettingsGroupTitle>
              {searching ? null : (
                <PermissionControl label={t('settings.mcp.tools.groupPermission', { group: title })} value={sharedEffect(group)}
                  onChange={(effect) => void save(Object.fromEntries(group.map((tool) => [tool.name, effect])))} />
              )}
            </div>
            <ul className="pt-1">
              {group.map((tool) => (
                <li key={tool.name} className="flex items-center justify-between gap-4 py-1.5">
                  <div className="min-w-0">
                    <div dir="ltr" className="truncate text-start typography-ui-label text-foreground" title={tool.name}>{tool.name}</div>
                    {tool.description ? <div dir="auto" className="truncate typography-meta text-muted-foreground" title={tool.description}>{tool.description}</div> : null}
                  </div>
                  <PermissionControl label={t('mcpToolPermissions.toolPermission', { server, tool: tool.name })} value={tool.effect}
                    onChange={(effect) => void save({ [tool.name]: effect })} />
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </SettingsSection>
  );
};
