import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { SettingsSection } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';

type DisclosureProps = {
  readonly title: React.ReactNode;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly contentClassName?: string;
  readonly keepMounted?: boolean;
  readonly children: React.ReactNode;
};

export const McpDisclosure: React.FC<DisclosureProps> = ({ title, open, onOpenChange, contentClassName, keepMounted, children }) => (
  <Collapsible open={open} onOpenChange={onOpenChange}>
    <CollapsibleTrigger className="oc-control-focus w-full justify-start gap-1 px-0 py-0.5 text-start">
      <Icon name="arrow-down-s" className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none', !open && '-rotate-90 rtl:rotate-90')} />
      {title}
    </CollapsibleTrigger>
    <CollapsibleContent className={contentClassName} keepMounted={keepMounted}>{children}</CollapsibleContent>
  </Collapsible>
);

type Props = Omit<DisclosureProps, 'title'> & {
  readonly summary?: string;
};

export const McpAdvanced: React.FC<Props> = ({ summary, ...props }) => {
  const { t } = useI18n();
  return <McpDisclosure {...props} title={<>
    <span className="typography-ui-label text-foreground">{t('settings.mcp.page.advanced.title')}</span>
    {summary ? <span className="min-w-0 truncate typography-micro text-muted-foreground">({summary})</span> : null}
  </>} />;
};

export const McpAdvancedSection: React.FC<Omit<Props, 'contentClassName'>> = (props) => (
  <SettingsSection settingsItem="mcp.advanced">
    <McpAdvanced {...props} contentClassName="space-y-8 pt-6" />
  </SettingsSection>
);
