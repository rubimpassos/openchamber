import type React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { SettingsFieldRow } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import type { ProtectedForm } from './protectedMcpForm';
import type { FieldFailure } from './protectedMcpPageTypes';
import { Field, SecretField, StringRows, TextField } from './protectedMcpFields';

type Props = {
  readonly form: ProtectedForm;
  readonly setForm: React.Dispatch<React.SetStateAction<ProtectedForm>>;
  readonly failure: FieldFailure | null;
  readonly revision?: number;
  readonly missing: readonly string[];
};

/** The OAuth settings of either transport, at the broker's `<transport>.oauth` field paths. */
export function ProtectedMcpOAuthFields({ form, setForm, failure, revision, missing }: Props) {
  const { t } = useI18n();
  const { oauth } = form;
  const path = `${form.transport}.oauth`;
  const update = (patch: Partial<ProtectedForm['oauth']>) => setForm((current) => ({ ...current, oauth: { ...current.oauth, ...patch } }));
  const updateParameter = (index: number, patch: Partial<ProtectedForm['oauth']['authorizationParams'][number]>) => update({
    authorizationParams: oauth.authorizationParams.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)),
  });
  return <>
    <SettingsFieldRow label="OAuth"><Switch checked={oauth.enabled} disabled={form.awsSso !== null} aria-label="OAuth" onCheckedChange={(enabled) => update({ enabled })} /></SettingsFieldRow>
    {oauth.enabled ? <>
      <StringRows label="settings.mcp.protectedPage.scopes" path={`${path}.scopes`} values={oauth.scopes} failure={failure} onChange={(scopes) => update({ scopes })} onCommit={() => {}} />
      <TextField path={`${path}.clientId`} label="settings.mcp.protectedPage.clientId" value={oauth.clientId} onChange={(clientId) => update({ clientId })} failure={failure} />
      <Field path={`${path}.clientSecret`} label={t('settings.mcp.protectedPage.clientSecret')} failure={failure}><SecretField key={revision} input={oauth.clientSecret} label={t('settings.mcp.protectedPage.clientSecret')} required={missing.includes('oauth_client_secret')} onChange={(secret) => update({ clientSecret: { ...oauth.clientSecret, secret } })} /></Field>
      <TextField path={`${path}.issuer`} label="settings.mcp.protectedPage.issuer" value={oauth.issuer} onChange={(issuer) => update({ issuer })} failure={failure} />
      <TextField path={`${path}.redirectUri`} label="settings.mcp.protectedPage.redirect" value={oauth.redirectUri} onChange={(redirectUri) => update({ redirectUri })} info={t('settings.mcp.protectedPage.redirectHelp')} failure={failure} />
      <Field path={`${path}.authorizationParams`} label={t('settings.mcp.protectedPage.authorizationParams')} description={t('settings.mcp.protectedPage.authorizationParamsHelp')} failure={failure}>
        {oauth.authorizationParams.map((row, index) => <div key={index} className="flex min-w-0 items-center gap-2">
          <Input value={row.name} aria-label={t('settings.mcp.page.env.key')} dir="ltr" className="font-mono typography-meta" onChange={(event) => updateParameter(index, { name: event.target.value })} />
          <Input value={row.value} aria-label={t('settings.mcp.page.env.value')} dir="ltr" className="font-mono typography-meta" onChange={(event) => updateParameter(index, { value: event.target.value })} />
          <Button variant="ghost" size="icon" aria-label={t('settings.mcp.protectedPage.actions.remove')} onClick={() => update({ authorizationParams: oauth.authorizationParams.filter((_, i) => i !== index) })}><Icon name="close" className="size-4" /></Button>
        </div>)}
        <Button variant="outline" size="sm" className="self-start" onClick={() => update({ authorizationParams: [...oauth.authorizationParams, { name: '', value: '' }] })}>{t('settings.mcp.protectedPage.actions.add')}</Button>
      </Field>
    </> : null}
  </>;
}
