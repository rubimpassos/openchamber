import { Input } from '@/components/ui/input';
import { SettingsInfoHint } from '@/components/sections/shared/SettingsInfoHint';
import { SETTINGS_FIELD_LABEL_CLASS } from '@/components/sections/shared/SettingsSection';

type Props = {
  readonly label: string;
  readonly hint: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder: string;
};

export function McpTimeoutField({ label, hint, value, onChange, placeholder }: Props) {
  return (
    <div className="flex flex-col gap-2 @xl:flex-row @xl:items-center @xl:gap-8">
      <div className="flex min-w-0 flex-row items-center gap-1 @xl:w-56 shrink-0">
        <span className={SETTINGS_FIELD_LABEL_CLASS}>{label}</span>
        <SettingsInfoHint>{hint}</SettingsInfoHint>
      </div>
      <Input
        type="number"
        min="1"
        step="1"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="w-32 font-mono px-2"
        inputSize="compact"
        data-bwignore="true"
        data-1p-ignore="true"
      />
    </div>
  );
}
