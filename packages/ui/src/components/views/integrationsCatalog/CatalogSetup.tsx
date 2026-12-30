import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ProjectSelect } from '@/components/sections/shared/ProjectSelect';
import { useI18n, type I18nKey } from '@/lib/i18n';
import type { CatalogEntry, CatalogMcpComponent } from '@/lib/integrations-catalog/registry';
import { CatalogAdvanced } from './CatalogConnection';

const requiresNoteKey = {
  node: 'integrationsCatalog.requires.node',
  python: 'integrationsCatalog.requires.python',
  docker: 'integrationsCatalog.requires.docker',
} satisfies Record<'node' | 'python' | 'docker', I18nKey>;

type Props = {
  readonly entry: CatalogEntry;
  readonly mcp: CatalogMcpComponent;
  readonly inputOf: (id: string) => string;
  readonly onInput: (id: string, value: string) => void;
  readonly token: string;
  readonly onToken: (value: string) => void;
  readonly copying: boolean;
  readonly target: Pick<React.ComponentProps<typeof ProjectSelect>, 'value' | 'onChange' | 'projects' | 'offersGlobal'>;
  readonly unavailable: I18nKey | null;
  readonly onRetry: () => void;
  readonly installButton: React.ReactNode;
  readonly children: React.ReactNode;
};

export function CatalogSetup({
  entry, mcp, inputOf, onInput, token, onToken, copying, target, unavailable, onRetry, installButton, children,
}: Props): React.ReactNode {
  const { t } = useI18n();
  const needsToken = mcp.auth === 'token' && Boolean(mcp.remote) && !copying;
  const notes = [
    ...(mcp.local ? [...(mcp.local.requires ?? []).map((requirement) => t(requiresNoteKey[requirement])), t('integrationsCatalog.local.note'), t('integrationsCatalog.requires.prefix')] : []),
    ...(mcp.auth === 'oauth' && mcp.remote && !copying ? [t('integrationsCatalog.oauth.note')] : []),
  ];
  return (
    <section className="oc-tile flex flex-col gap-4 rounded-xl p-4">
      <div className="flex max-w-xs flex-col gap-1.5">
        <span className="text-sm text-muted-foreground">{t('settings.mcp.use.title')}</span>
        <ProjectSelect
          value={target.value} onChange={target.onChange} projects={target.projects} offersGlobal={target.offersGlobal}
          label={t('settings.mcp.use.title')} placeholder={t('settings.mcp.use.choose')}
        />
      </div>
      {(copying ? [] : entry.inputs ?? []).map((input) => {
        const inputId = `catalog-input-${entry.id}-${input.id}`;
        return (
          <div key={input.id} className="flex max-w-xs flex-col gap-1.5">
            <label htmlFor={inputId} className="text-sm text-muted-foreground">{t(input.labelKey)}</label>
            {input.options ? (
              <Select value={inputOf(input.id)} onValueChange={(value) => onInput(input.id, value)}>
                <SelectTrigger id={inputId} className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {input.options.map((option) => <SelectItem key={option} value={option}>{option}</SelectItem>)}
                </SelectContent>
              </Select>
            ) : (
              <Input
                id={inputId}
                value={inputOf(input.id)}
                onChange={(event) => onInput(input.id, event.target.value)}
                placeholder={input.placeholder}
              />
            )}
          </div>
        );
      })}
      {needsToken ? (
        <div className="flex max-w-xs flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor={`catalog-token-${entry.id}`} className="text-sm text-muted-foreground">
              {t('integrationsCatalog.token.label')}
            </label>
            {mcp.tokenHelpUrl ? (
              <a href={mcp.tokenHelpUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground">
                {t('integrationsCatalog.token.getToken')}
                <Icon name="external-link" className="size-3.5" />
              </a>
            ) : null}
          </div>
          <Input
            id={`catalog-token-${entry.id}`}
            type="password"
            autoComplete="off"
            value={token}
            onChange={(event) => onToken(event.target.value)}
            placeholder={t('integrationsCatalog.token.placeholder')}
          />
          {mcp.remote?.tokenOptional ? (
            <p className="text-sm text-muted-foreground">{t('integrationsCatalog.token.optional')}</p>
          ) : null}
        </div>
      ) : null}
      {unavailable ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="min-w-0 flex-1 basis-60 text-sm text-[var(--status-warning-text)]">{t(unavailable)}</p>
          <Button variant="outline" size="sm" onClick={onRetry}>{t('settings.providers.page.actions.tryAgain')}</Button>
        </div>
      ) : null}
      {installButton}
      {notes.length > 0 ? <p className="text-sm text-muted-foreground">{notes.join(' ')}</p> : null}
      <CatalogAdvanced>{children}</CatalogAdvanced>
    </section>
  );
}
