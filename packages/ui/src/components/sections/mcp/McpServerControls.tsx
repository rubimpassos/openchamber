import React from 'react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Icon } from '@/components/icon/Icon';
import type { SettingsCardAction } from '@/components/sections/shared/SettingsCards';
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
