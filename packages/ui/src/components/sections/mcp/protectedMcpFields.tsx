import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select';
import { SettingsStackedField, SETTINGS_HELPER_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n, type I18nKey } from '@/lib/i18n';
import type { ProtectedForm } from './protectedMcpForm';
import { matchesField, type FieldFailure } from './protectedMcpPageTypes';

/** Keep a broker refusal beside its field, including dynamic env/header names. */
export function Field({ path, failure, children, ...props }: React.ComponentProps<typeof SettingsStackedField> & {
  readonly path: string; readonly failure: FieldFailure | null;
}) {
  const invalid = matchesField(failure, path);
  return <div data-protected-field={path}>
    <SettingsStackedField {...props} controlClassName="flex-col items-stretch">
      {children}
      <p role={invalid ? 'alert' : undefined} className="min-h-5 typography-meta text-[var(--status-error-text)]">{invalid ? failure?.message : null}</p>
    </SettingsStackedField>
  </div>;
}

/** A stored value has no representation in the renderer. Replace reveals an empty input. */
export function SecretField({ input, label, required, multiline = false, onChange }: {
  readonly input: ProtectedForm['oauth']['clientSecret']; readonly label: string; readonly required: boolean;
  readonly multiline?: boolean; readonly onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const [replacing, setReplacing] = React.useState(false);
  if (input.stored && !required && !replacing && !input.secret) {
    return <div className="flex min-h-8 items-center gap-2">
      <span className={SETTINGS_HELPER_CLASS}>{t('settings.mcp.protectedPage.credentials.stored')}</span>
      <Button variant="ghost" size="sm" onClick={() => setReplacing(true)}>{t('settings.mcp.protectedPage.actions.replace')}</Button>
    </div>;
  }
  const props = { value: input.secret, onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(event.target.value),
    'aria-label': label, autoComplete: 'new-password', dir: 'ltr', className: 'font-mono typography-meta' };
  return <div className="space-y-1.5">
    {multiline ? <Textarea {...props} rows={4} /> : <Input {...props} type="password" />}
    {replacing && !required ? <Button variant="ghost" size="xs" onClick={() => { onChange(''); setReplacing(false); }}>{t('settings.common.actions.cancel')}</Button> : null}
  </div>;
}

/** Policy lists and OAuth scopes include removal without a blur target. */
export function StringRows({ label, path, values, onChange, onCommit, failure, maxItems, maxLength, description }: {
  readonly label: I18nKey; readonly path: string; readonly values: readonly string[];
  readonly onChange: (values: string[]) => void; readonly onCommit: () => void; readonly failure: FieldFailure | null;
  readonly maxItems?: number; readonly maxLength?: number; readonly description?: string;
}) {
  const { t } = useI18n();
  return <Field label={t(label)} path={path} failure={failure} description={description}>
    {values.map((value, index) => <div key={index} className="flex min-w-0 items-center gap-2">
      <Input value={value} aria-label={t(label)} dir="ltr" className="font-mono typography-meta" maxLength={maxLength}
        onChange={(event) => onChange(values.map((entry, i) => i === index ? event.target.value : entry))} />
      <Button variant="ghost" size="icon" aria-label={t('settings.mcp.protectedPage.actions.remove')} onClick={() => { onChange(values.filter((_, i) => i !== index)); onCommit(); }}><Icon name="close" className="size-4" /></Button>
    </div>)}
    <Button variant="outline" size="sm" className="self-start" disabled={maxItems !== undefined && values.length >= maxItems}
      onClick={() => onChange([...values, ''])}>{t('settings.mcp.protectedPage.actions.add')}</Button>
  </Field>;
}

export function TextField({ path, label, value, onChange, info, failure, suggestions = [] }: {
  readonly path: string; readonly label: I18nKey; readonly value: string; readonly onChange: (value: string) => void;
  readonly info?: string; readonly failure: FieldFailure | null; readonly suggestions?: readonly string[];
}) {
  const { t } = useI18n();
  const listId = React.useId();
  return <Field path={path} label={t(label)} failure={failure} info={info}>
    <Input value={value} onChange={(event) => onChange(event.target.value)} aria-label={t(label)} list={suggestions.length ? listId : undefined}
      aria-invalid={matchesField(failure, path) || undefined} dir="ltr" className="font-mono typography-meta" />
    {suggestions.length ? <datalist id={listId}>{suggestions.map((suggestion) => <option key={suggestion} value={suggestion} />)}</datalist> : null}
  </Field>;
}

const KIND_KEYS = {
  text: 'settings.mcp.protectedPage.kind.text', secret: 'settings.mcp.protectedPage.kind.secret',
  secretFile: 'settings.mcp.protectedPage.kind.secretFile', state: 'settings.mcp.protectedPage.kind.state',
  oauthCredentials: 'settings.mcp.protectedPage.kind.oauthCredentials', oauthAccount: 'settings.mcp.protectedPage.kind.oauthAccount',
} as const satisfies Record<ProtectedForm['env'][number]['kind'], I18nKey>;

export function KindSelect<T extends keyof typeof KIND_KEYS>({ value, options, onChange }: {
  readonly value: T; readonly options: readonly T[]; readonly onChange: (value: T) => void;
}) {
  const { t } = useI18n();
  return <Select value={value} onValueChange={(candidate) => {
    const next = options.find((option) => option === candidate);
    if (next) onChange(next);
  }}>
    <SelectTrigger aria-label={t('settings.mcp.protectedPage.kind.label')}><span className="truncate">{t(KIND_KEYS[value])}</span></SelectTrigger>
    <SelectContent>{options.map((option) => <SelectItem key={option} value={option}>{t(KIND_KEYS[option])}</SelectItem>)}</SelectContent>
  </Select>;
}
