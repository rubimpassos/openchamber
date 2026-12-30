import type React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SettingsSection, SettingsFieldRow, SettingsChipGroup } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import type { ProtectedForm } from './protectedMcpForm';
import type { FieldFailure } from './protectedMcpPageTypes';
import { Field, KindSelect, SecretField, TextField } from './protectedMcpFields';
import { ProtectedMcpOAuthFields } from './protectedMcpOAuthFields';
import { ProtectedMcpAwsSso } from './ProtectedMcpAwsSso';

type EnvKind = ProtectedForm['env'][number]['kind'];
const ENV_KINDS: readonly EnvKind[] = ['text', 'secret', 'secretFile', 'state'];
const OAUTH_ENV_KINDS: readonly EnvKind[] = ['oauthCredentials', 'oauthAccount'];

type Props = {
  readonly form: ProtectedForm;
  readonly setForm: React.Dispatch<React.SetStateAction<ProtectedForm>>;
  readonly failure: FieldFailure | null;
  readonly revision?: number;
  readonly missing: readonly string[];
  readonly leading?: React.ReactNode;
};

/** Destination fields retain local edits until explicit Save. */
export function ProtectedMcpDefinitionFields({ form, setForm, failure, revision, missing, leading }: Props) {
  const { t } = useI18n();
  const updateEnv = (index: number, patch: Partial<ProtectedForm['env'][number]>) => setForm((current) => ({ ...current, env: current.env.map((row, i) => i === index ? { ...row, ...patch } : row) }));
  const updateHeader = (index: number, patch: Partial<ProtectedForm['headers'][number]>) => setForm((current) => ({ ...current, headers: current.headers.map((row, i) => i === index ? { ...row, ...patch } : row) }));
  return <>
    <SettingsSection title={t('settings.mcp.page.connection.title')} contentClassName="space-y-4">
      {leading}
      {form.transport === 'stdio' ? <>
        <SettingsFieldRow label={t('settings.mcp.protectedPage.command')}><SettingsChipGroup value={form.command.kind} onChange={(kind) => setForm({ ...form, command: kind === 'path' ? { kind, path: '' } : { kind, package: '', version: '', bin: '' } })} options={[
          { value: 'path', label: t('settings.mcp.protectedPage.executable') }, { value: 'package', label: t('settings.mcp.protectedPage.package') },
        ]} /></SettingsFieldRow>
        {form.command.kind === 'path' ? <TextField path="stdio.command" label="settings.mcp.protectedPage.executable" value={form.command.path} onChange={(path) => setForm({ ...form, command: { kind: 'path', path } })} failure={failure} />
          : <>{(['package', 'version', 'bin'] as const).map((key) => <TextField key={key} path={`stdio.command.${key}`}
            label={key === 'package' ? 'settings.mcp.protectedPage.packageName' : key === 'version' ? 'settings.mcp.protectedPage.version' : 'settings.mcp.protectedPage.bin'}
            value={form.command.kind === 'package' ? form.command[key] : ''} failure={failure}
            onChange={(value) => setForm((current) => current.command.kind === 'package' ? { ...current, command: { ...current.command, [key]: value } } : current)} />)}</>}
        <Field label={t('settings.mcp.protectedPage.arguments')} path="stdio.args" failure={failure}>
          {form.args.map((arg, index) => <div key={index} className="flex min-w-0 flex-wrap items-center gap-2">
            <KindSelect value={arg.kind} options={['text', 'state']} onChange={(kind) => setForm({ ...form, args: form.args.map((entry, i) => i === index ? { ...entry, kind } : entry) })} />
            <Input value={arg.value} aria-label={t('settings.mcp.protectedPage.arguments')} dir="ltr" className="min-w-0 flex-1 font-mono typography-meta" onChange={(event) => setForm({ ...form, args: form.args.map((entry, i) => i === index ? { ...entry, value: event.target.value } : entry) })} />
            <Button variant="ghost" size="icon" aria-label={t('settings.mcp.protectedPage.actions.remove')} onClick={() => setForm({ ...form, args: form.args.filter((_, i) => i !== index) })}><Icon name="close" className="size-4" /></Button>
          </div>)}
          <Button variant="outline" size="sm" className="self-start" onClick={() => setForm({ ...form, args: [...form.args, { kind: 'text', value: '' }] })}>{t('settings.mcp.protectedPage.actions.add')}</Button>
        </Field>
      </> : <TextField path="http.url" label="settings.mcp.protectedPage.url" value={form.url} onChange={(url) => setForm({ ...form, url })} failure={failure} />}
      <ProtectedMcpOAuthFields form={form} setForm={setForm} failure={failure} revision={revision} missing={missing} />
    </SettingsSection>
    {form.transport === 'stdio' ? <ProtectedMcpAwsSso value={form.awsSso} failure={failure}
      disabled={form.oauth.enabled} onChange={(awsSso) => setForm((current) => ({ ...current, awsSso }))} /> : null}
    <SettingsSection title={t(form.transport === 'stdio' ? 'settings.mcp.page.env.title' : 'settings.mcp.protectedPage.headers')} contentClassName="space-y-4">
      {form.transport === 'stdio' ? form.env.map((row, index) => <Field key={index} path={`stdio.env.${row.key}`} label={row.key || t('settings.mcp.page.env.key')} failure={failure}>
        <div className="flex min-w-0 flex-wrap items-center gap-2"><Input value={row.key} aria-label={t('settings.mcp.page.env.key')} dir="ltr" className="min-w-24 flex-1 font-mono typography-meta" onChange={(event) => updateEnv(index, { key: event.target.value })} />
          <div className="flex items-center gap-2"><KindSelect value={row.kind} options={form.oauth.enabled || OAUTH_ENV_KINDS.includes(row.kind) ? [...ENV_KINDS, ...OAUTH_ENV_KINDS] : ENV_KINDS} onChange={(kind) => updateEnv(index, { kind, secret: '', text: '', stored: false, slot: kind === 'secret' || kind === 'secretFile' ? row.slot : null })} />
            <Button variant="ghost" size="icon" aria-label={t('settings.mcp.protectedPage.actions.remove')} onClick={() => setForm({ ...form, env: form.env.filter((_, i) => i !== index) })}><Icon name="close" className="size-4" /></Button></div></div>
        {row.kind === 'secret' || row.kind === 'secretFile' ? <SecretField key={`${revision}:${row.kind}`} input={row} label={row.key || t('settings.mcp.page.env.value')} required={missing.includes(row.key)} multiline={row.kind === 'secretFile'} onChange={(secret) => updateEnv(index, { secret })} />
          : row.kind === 'text' || row.kind === 'state' ? <Input value={row.text} aria-label={row.key || t('settings.mcp.page.env.value')} dir="ltr" className="font-mono typography-meta" onChange={(event) => updateEnv(index, { text: event.target.value })} /> : null}
      </Field>) : form.headers.map((row, index) => <Field key={index} path={`http.headers.${row.name}`} label={row.name || t('settings.mcp.protectedPage.headers')} failure={failure}>
        <div className="flex min-w-0 flex-wrap items-center gap-2"><Input value={row.name} aria-label={t('settings.mcp.protectedPage.headerName')} dir="ltr" className="min-w-0 flex-1 font-mono typography-meta" onChange={(event) => updateHeader(index, { name: event.target.value })} />
          <KindSelect value={row.kind} options={['text', 'secret']} onChange={(kind) => updateHeader(index, { kind, secret: '', text: '', stored: false, slot: null })} />
          <Button variant="ghost" size="icon" aria-label={t('settings.mcp.protectedPage.actions.remove')} onClick={() => setForm({ ...form, headers: form.headers.filter((_, i) => i !== index) })}><Icon name="close" className="size-4" /></Button></div>
        {row.kind === 'secret' ? <><SecretField key={revision} input={row} label={row.name || t('settings.mcp.page.env.value')} required={missing.includes(row.name)} onChange={(secret) => updateHeader(index, { secret })} /><Input value={row.prefix} aria-label={t('settings.mcp.protectedPage.prefix')} placeholder="Bearer " dir="ltr" className="font-mono typography-meta" onChange={(event) => updateHeader(index, { prefix: event.target.value })} /></>
          : <Input value={row.text} aria-label={row.name || t('settings.mcp.page.env.value')} dir="ltr" className="font-mono typography-meta" onChange={(event) => updateHeader(index, { text: event.target.value })} />}
      </Field>)}
      <Button variant="outline" size="sm" onClick={() => form.transport === 'stdio'
        ? setForm({ ...form, env: [...form.env, { key: '', kind: 'secret', text: '', slot: null, stored: false, secret: '' }] })
        : setForm({ ...form, headers: [...form.headers, { name: '', kind: 'secret', text: '', prefix: '', slot: null, stored: false, secret: '' }] })}>{t(form.transport === 'stdio' ? 'settings.mcp.page.env.addEnvironmentVariable' : 'settings.mcp.protectedPage.addHeader')}</Button>
    </SettingsSection>
  </>;
}
