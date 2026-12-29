import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SettingsSection, SettingsCheckboxRow, SettingsControlGroup } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import type { ProtectedAwsSso } from './protectedMcpSchemas';
import { Field } from './protectedMcpFields';
import { matchesField, type FieldFailure } from './protectedMcpPageTypes';

type Props = {
  readonly value: ProtectedAwsSso | null;
  readonly onChange: (value: ProtectedAwsSso | null) => void;
  readonly failure: FieldFailure | null;
  readonly disabled: boolean;
};

/** AWS profile mappings stay editable as strings, including leading zero account digits. */
export function ProtectedMcpAwsSso({ value, onChange, failure, disabled }: Props) {
  const { t } = useI18n();
  const labels = {
    startUrl: t('settings.mcp.protectedPage.aws.startUrl'), region: t('settings.mcp.protectedPage.aws.region'),
    defaultProfile: t('settings.mcp.protectedPage.aws.defaultProfile'),
    name: t('settings.mcp.protectedPage.aws.profileName'), accountId: t('settings.mcp.protectedPage.aws.accountId'),
    roleName: t('settings.mcp.protectedPage.aws.roleName'),
  };
  return <SettingsSection title="AWS IAM Identity Center" contentClassName="space-y-4">
    <SettingsCheckboxRow control="checkbox" checked={value !== null} disabled={disabled} label={t('settings.mcp.protectedPage.aws.enable')}
      onChange={(enabled) => onChange(enabled ? { startUrl: '', region: '', defaultProfile: 'default',
        profiles: [{ name: 'default', accountId: '', roleName: '' }] } : null)} />
    {value ? <>
      {(['startUrl', 'region', 'defaultProfile'] as const).map((key) =>
        <Field key={key} path={`stdio.awsSso.${key}`} label={labels[key]} failure={failure}>
          <Input value={value[key]} aria-label={labels[key]} aria-invalid={matchesField(failure, `stdio.awsSso.${key}`) || undefined}
            dir="ltr" className="font-mono typography-meta" onChange={(event) => onChange({ ...value, [key]: event.target.value })} />
        </Field>)}
      <Field path="stdio.awsSso.profiles" label={t('settings.mcp.protectedPage.aws.profiles')} failure={failure}>
        {value.profiles.map((profile, index) => <SettingsControlGroup key={index} title={t('settings.mcp.protectedPage.aws.profile', { number: index + 1 })}>
          {(['name', 'accountId', 'roleName'] as const).map((key) =>
            <Field key={key} path={`stdio.awsSso.profiles.${index}.${key}`} label={labels[key]} failure={failure}>
              <Input value={profile[key]} aria-label={`${labels[key]} ${index + 1}`}
                aria-invalid={matchesField(failure, `stdio.awsSso.profiles.${index}.${key}`) || undefined}
                dir="ltr" inputMode={key === 'accountId' ? 'numeric' : 'text'} className="font-mono typography-meta"
                onChange={(event) => onChange({ ...value, profiles: value.profiles.map((row, i) => i === index ? { ...row, [key]: event.target.value } : row) })} />
            </Field>)}
          <Button variant="ghost" size="sm" onClick={() => onChange({ ...value, profiles: value.profiles.filter((_, i) => i !== index) })}>
            {t('settings.mcp.protectedPage.actions.remove')}
          </Button>
        </SettingsControlGroup>)}
        <Button variant="outline" size="sm" className="self-start" onClick={() => onChange({ ...value, profiles: [...value.profiles, { name: '', accountId: '', roleName: '' }] })}>
          {t('settings.mcp.protectedPage.aws.addProfile')}
        </Button>
      </Field>
    </> : null}
  </SettingsSection>;
}
