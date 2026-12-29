import React from 'react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Icon } from '@/components/icon/Icon';
import type { SettingsCardAction } from '@/components/sections/shared/SettingsCards';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { McpStatusTone } from './mcpServerState';

const TONE_CLASS = {
  success: 'text-[var(--status-success-text)]',
  warning: 'text-[var(--status-warning-text)]',
  error: 'text-[var(--status-error-text)]',
  neutral: 'text-muted-foreground',
} as const satisfies Record<McpStatusTone, string>;

export const McpStatusLabel: React.FC<{ readonly tone: McpStatusTone; readonly children: React.ReactNode }> = ({ tone, children }) => (
  <span className={cn('inline-flex shrink-0 items-center gap-1.5 typography-meta', TONE_CLASS[tone])}>
    {tone === 'neutral' ? null : <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />}
    {children}
  </span>
);

export const McpActionsMenu: React.FC<{ readonly label: string; readonly actions: readonly SettingsCardAction[]; readonly disabled?: boolean }> = ({ label, actions, disabled }) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button variant="ghost" size="icon" className="size-7 shrink-0 text-muted-foreground hover:text-foreground" disabled={disabled} aria-label={label} title={label}>
        <Icon name="more" className="size-4" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-fit min-w-32">
      {actions.map((action) => (
        <DropdownMenuItem key={action.label} variant={action.destructive ? 'destructive' : 'default'} onClick={action.onSelect}>
          {action.icon ? <Icon name={action.icon} className="size-4" /> : null}
          {action.label}
        </DropdownMenuItem>
      ))}
    </DropdownMenuContent>
  </DropdownMenu>
);

type Props = {
  readonly name: string;
  readonly title: string;
  readonly subtitle: string;
  readonly locked?: boolean;
  readonly status: { readonly label: string; readonly tone: McpStatusTone } | null;
  readonly step?: { readonly label: string; readonly primary?: boolean; readonly onSelect: () => void } | null;
  readonly actions?: readonly SettingsCardAction[];
  readonly busy?: boolean;
  readonly onOpen?: () => void;
};

export const McpServerRow: React.FC<Props> = ({ name, title, subtitle, locked, status, step, actions = [], busy = false, onOpen }) => {
  const { t } = useI18n();
  const heading = <>
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="truncate typography-ui-label text-foreground" title={name}>{title}</span>
      {locked ? <><Icon name="lock" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /><span className="sr-only">{t('settings.mcp.page.scope.protected')}</span></> : null}
    </span>
    <span className="block truncate typography-meta text-muted-foreground" title={subtitle}>{subtitle}</span>
  </>;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3" aria-busy={busy || undefined}>
      {onOpen ? (
        <button type="button" onClick={onOpen} disabled={busy} className="oc-control-focus min-w-0 flex-1 basis-40 rounded-md text-start outline-none">{heading}</button>
      ) : <div className="min-w-0 flex-1 basis-40">{heading}</div>}
      <div className="ms-auto flex shrink-0 items-center gap-2">
        {status ? <McpStatusLabel tone={status.tone}>{status.label}</McpStatusLabel> : null}
        {step ? <Button size="sm" variant={step.primary ? 'default' : 'outline'} disabled={busy} onClick={step.onSelect}>{step.label}</Button> : null}
        {actions.length > 0
          ? <McpActionsMenu label={t('settings.mcp.grid.actionsAria', { name })} actions={actions} disabled={busy} />
          : <span aria-hidden className="size-7 shrink-0" />}
      </div>
    </li>
  );
};
