import React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { BusyDots } from '@/components/ui/busy-dots';
import { toast } from '@/components/ui';
import { SettingsStackedField, SETTINGS_HELPER_CLASS } from '@/components/sections/shared/SettingsSection';
import type { useProtectedMcpSignIn, useProtectedMcpSignInState } from '@/hooks/useProtectedMcpSignIn';
import { copyTextToClipboard } from '@/lib/clipboard';
import { useI18n } from '@/lib/i18n';
import { openExternalUrl } from '@/lib/url';
import { Field } from './protectedMcpFields';
import { ERROR_KEYS, type FieldFailure } from './protectedMcpPageTypes';

export function ProtectedSignInProgress({ state, signIn, failure = null }: {
  readonly state: ReturnType<typeof useProtectedMcpSignInState>;
  readonly signIn: ReturnType<typeof useProtectedMcpSignIn>;
  readonly failure?: FieldFailure | null;
}) {
  const { t } = useI18n();
  const { flow, address, setAddress, outcome } = state;
  const copy = async (value: string, copiedKey: Parameters<typeof t>[0], failedKey: Parameters<typeof t>[0]) => {
    const copied = await copyTextToClipboard(value);
    if (copied.ok) toast.success(t(copiedKey));
    else toast.error(t(failedKey));
  };
  const outcomeKey = outcome && outcome !== 'authorized' ? ERROR_KEYS.get(outcome) : null;
  return <div className="space-y-3">
    {flow.kind === 'waiting' || flow.kind === 'finishing' ? <>
      {flow.userCode ? <SettingsStackedField label={t('settings.mcp.protectedPage.aws.code')}>
        <div className="flex min-w-0 items-center gap-2">
          <Input value={flow.userCode} readOnly aria-label={t('settings.mcp.protectedPage.aws.code')} dir="ltr" className="min-w-0 flex-1 font-mono typography-meta" />
          <Button variant="outline" size="sm" onClick={() => void copy(flow.userCode ?? '', 'settings.mcp.protectedPage.aws.codeCopied', 'settings.mcp.protectedPage.aws.codeCopyFailed')}>{t('settings.providers.page.actions.copy')}</Button>
        </div>
      </SettingsStackedField> : null}
      <div className="flex min-w-0 items-center gap-2">
        <Input value={flow.authorizationUrl} readOnly inputSize="compact" aria-label={t('settings.providers.page.auth.oauth.linkLabel')} dir="ltr" className="min-w-0 flex-1 font-mono typography-meta" />
        <div className="flex shrink-0 gap-1">
          <Button variant="outline" size="sm" onClick={() => void openExternalUrl(flow.authorizationUrl)}>{t('settings.providers.page.actions.open')}</Button>
          <Button variant="outline" size="sm" onClick={() => void copy(flow.authorizationUrl, 'settings.providers.page.toast.oauthLinkCopied', 'settings.providers.page.toast.oauthLinkCopyFailed')}>{t('settings.providers.page.actions.copy')}</Button>
        </div>
      </div>
    </> : null}
    {flow.kind !== 'idle' ? <div className="flex flex-wrap items-center justify-between gap-2">
      <span className={SETTINGS_HELPER_CLASS}>{t('settings.mcp.protectedPage.waiting')}<BusyDots /></span>
      <div className="flex shrink-0 items-center gap-1">
        {flow.kind === 'waiting' && flow.provider === 'oauth' && !flow.needsAddress
          ? <Button variant="ghost" size="sm" onClick={signIn.askForAddress}>{t('settings.mcp.protectedPage.notReturned')}</Button> : null}
        <Button variant="ghost" size="sm" onClick={signIn.cancel}>{t('settings.common.actions.cancel')}</Button>
      </div>
    </div> : null}
    {(flow.kind === 'waiting' || flow.kind === 'finishing') && flow.needsAddress ? <Field path="oauth.address" label={t('settings.mcp.protectedPage.address')} description={t('settings.mcp.protectedPage.addressHelp')} failure={failure}>
      <div className="flex min-w-0 items-center gap-2">
        <Input value={address} aria-label={t('settings.mcp.protectedPage.address')} dir="ltr" disabled={flow.kind === 'finishing'} onChange={(event) => setAddress(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') void signIn.paste(); }} className="min-w-0 flex-1 font-mono typography-meta" />
        <Button size="sm" onClick={() => void signIn.paste()} disabled={!address.trim() || flow.kind === 'finishing'}>{t('settings.mcp.protectedPage.actions.finish')}</Button>
      </div>
    </Field> : null}
    <p aria-live="polite" className={SETTINGS_HELPER_CLASS}>{outcomeKey ? t(outcomeKey) : outcome === 'authorized' ? null : outcome}</p>
  </div>;
}
