import type React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { SettingsSection, SettingsControlGroup, SettingsCheckboxRow } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import type { ProtectedForm } from './protectedMcpForm';
import type { FieldFailure } from './protectedMcpPageTypes';
import { Field, StringRows, TextField } from './protectedMcpFields';

type Rule = ProtectedForm['policy']['argumentPolicy'][number];
type Props = {
  readonly form: ProtectedForm;
  readonly setForm: React.Dispatch<React.SetStateAction<ProtectedForm>>;
  readonly failure: FieldFailure | null;
  readonly onCommit: () => void;
  readonly disabled: boolean;
  readonly control: 'switch' | 'checkbox';
  readonly toolNames?: readonly string[];
};

export function ProtectedMcpPolicyFields({ form, setForm, failure, onCommit, disabled, control, toolNames }: Props) {
  const { t } = useI18n();
  const updateRule = (index: number, rule: Rule) => setForm((current) => ({
    ...current, policy: { ...current.policy, argumentPolicy: current.policy.argumentPolicy.map((entry, i) => i === index ? rule : entry) },
  }));
  const lists = (['allowTools', 'denyTools'] as const).filter((key) => form.policy[key].length > 0);
  return <>
    {lists.length ? <SettingsSection title={t('settings.mcp.protectedPage.tools')} info={t('settings.mcp.protectedPage.toolHelp')} contentClassName="space-y-4">
      {lists.map((key) => <StringRows key={key} path={`policy.${key}`}
        label={key === 'allowTools' ? 'settings.mcp.protectedPage.allowedTools' : 'settings.mcp.protectedPage.hiddenTools'}
        values={form.policy[key]} failure={failure} onChange={(values) => setForm({ ...form, policy: { ...form.policy, [key]: values } })} onCommit={onCommit} />)}
    </SettingsSection> : null}
    <SettingsSection>
      <Field path="policy.defaultArguments" label={t('settings.mcp.protectedPage.defaultArguments')} failure={failure}>
        {form.policy.defaultArguments.map((row, index) => <div key={index} className="flex min-w-0 items-center gap-2">
          {(['name', 'value'] as const).map((key) => <Input key={key} value={row[key]} aria-label={t(key === 'name' ? 'settings.mcp.page.env.key' : 'settings.mcp.page.env.value')} dir="ltr" className="font-mono typography-meta" onChange={(event) => setForm({ ...form, policy: { ...form.policy, defaultArguments: form.policy.defaultArguments.map((entry, i) => i === index ? { ...entry, [key]: event.target.value } : entry) } })} />)}
          <Button variant="ghost" size="icon" aria-label={t('settings.mcp.protectedPage.actions.remove')} onClick={() => { setForm({ ...form, policy: { ...form.policy, defaultArguments: form.policy.defaultArguments.filter((_, i) => i !== index) } }); onCommit(); }}><Icon name="close" className="size-4" /></Button>
        </div>)}
        <Button variant="outline" size="sm" className="self-start" onClick={() => setForm({ ...form, policy: { ...form.policy, defaultArguments: [...form.policy.defaultArguments, { name: '', value: '' }] } })}>{t('settings.mcp.protectedPage.actions.add')}</Button>
      </Field>
    </SettingsSection>
    <SettingsSection title={t('settings.mcp.protectedPage.argumentPolicy')} description={t('settings.mcp.protectedPage.argumentPolicyHelp')}
      info={t('settings.mcp.protectedPage.argumentPolicyInfo')} contentClassName="space-y-6">
      <Field path="policy.argumentPolicy" failure={failure} label={t('settings.mcp.protectedPage.argumentRules')}>
        {form.policy.argumentPolicy.map((rule, index) => <SettingsControlGroup key={index}
          title={t('settings.mcp.protectedPage.argumentRule', { number: index + 1 })}>
          <TextField path={`policy.argumentPolicy.${index}.tool`} label="settings.mcp.protectedPage.ruleTool" suggestions={toolNames}
            value={rule.tool} failure={failure} onChange={(tool) => updateRule(index, { ...rule, tool })} />
          <TextField path={`policy.argumentPolicy.${index}.argument`} label="settings.mcp.protectedPage.ruleArgument"
            value={rule.argument} failure={failure} onChange={(argument) => updateRule(index, { ...rule, argument })} />
          <SettingsCheckboxRow control={control} checked={rule.allow !== undefined} disabled={disabled || rule.deny === undefined}
            label={t('settings.mcp.protectedPage.restrictAllowedValues')} onChange={(checked) => {
              // An empty allow list refuses every call to the tool, so it waits for its first value before saving.
              if (checked) { updateRule(index, { ...rule, allow: [] }); return; }
              if (rule.deny !== undefined) { const { allow: _allow, ...rest } = rule; updateRule(index, { ...rest, deny: rule.deny }); }
              onCommit();
            }} />
          {rule.allow !== undefined ? <StringRows path={`policy.argumentPolicy.${index}.allow`} label="settings.mcp.protectedPage.allowedValues"
            values={rule.allow} maxItems={512} maxLength={512} failure={failure} description={t('settings.mcp.protectedPage.emptyAllow')}
            onChange={(allow) => updateRule(index, { ...rule, allow })} onCommit={onCommit} /> : null}
          <SettingsCheckboxRow control={control} checked={rule.deny !== undefined} disabled={disabled || rule.allow === undefined}
            label={t('settings.mcp.protectedPage.blockDeniedValues')} onChange={(checked) => {
              if (checked) updateRule(index, { ...rule, deny: [] });
              else if (rule.allow !== undefined) { const { deny: _deny, ...rest } = rule; updateRule(index, { ...rest, allow: rule.allow }); }
              onCommit();
            }} />
          {rule.deny !== undefined ? <StringRows path={`policy.argumentPolicy.${index}.deny`} label="settings.mcp.protectedPage.deniedValues"
            values={rule.deny} maxItems={512} maxLength={512} failure={failure} description={t('settings.mcp.protectedPage.emptyDeny')}
            onChange={(deny) => updateRule(index, { ...rule, deny })} onCommit={onCommit} /> : null}
          <Button variant="ghost" size="sm" onClick={() => {
            setForm({ ...form, policy: { ...form.policy, argumentPolicy: form.policy.argumentPolicy.filter((_, i) => i !== index) } });
            onCommit();
          }}>{t('settings.mcp.protectedPage.removeRule')}</Button>
        </SettingsControlGroup>)}
        <Button variant="outline" size="sm" className="self-start" disabled={form.policy.argumentPolicy.length >= 64}
          onClick={() => setForm({ ...form, policy: { ...form.policy, argumentPolicy: [...form.policy.argumentPolicy, { tool: '', argument: '', deny: [] }] } })}>
          {t('settings.mcp.protectedPage.addRule')}
        </Button>
      </Field>
    </SettingsSection>
    <SettingsSection title={t('settings.mcp.protectedPage.instructions')}>
      <Field path="instructions" label={t('settings.mcp.protectedPage.instructions')} failure={failure}
        description={t('settings.mcp.protectedPage.instructionsHelp')}>
        <Textarea rows={4} value={form.instructions} aria-label={t('settings.mcp.protectedPage.instructions')}
          onChange={(event) => setForm({ ...form, instructions: event.target.value })} />
      </Field>
    </SettingsSection>
  </>;
}
