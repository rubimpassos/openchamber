import React from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ProjectLabel, ProjectPickerSheet } from '@/components/chat/composer/ui/DraftTargetSelectors';
import { dropdownTriggerVariants } from '@/components/ui/dropdown-trigger';
import { useThemeSystem } from '@/contexts/useThemeSystem';
import { Icon } from '@/components/icon/Icon';
import { cn } from '@/lib/utils';
import { useI18n } from '@/lib/i18n';
import { useUIStore } from '@/stores/useUIStore';
import { GLOBAL_TARGET } from './projectTarget';

type ProjectOption = React.ComponentProps<typeof ProjectLabel>['project'];

const GLOBAL_ID = 'machine-only';

type Props = {
  readonly value: string | null;
  readonly onChange: (path: string) => void;
  readonly projects: readonly ProjectOption[];
  readonly unlisted?: ProjectOption;
  readonly offersGlobal?: boolean;
  readonly placeholder?: string;
  readonly label: string;
  readonly title?: string;
  readonly disabled?: boolean;
  readonly className?: string;
};

export function ProjectTargetLabel({ project }: { readonly project: ProjectOption | null }) {
  const { t } = useI18n();
  const { currentTheme } = useThemeSystem();
  return <ProjectLabel project={project ?? { id: GLOBAL_ID, path: GLOBAL_TARGET, label: t('settings.common.scope.global') }} theme={currentTheme} />;
}

export function ProjectSelect({ value, onChange, projects, unlisted, offersGlobal = true, placeholder, label, title, disabled, className }: Props) {
  const { t } = useI18n();
  const { currentTheme } = useThemeSystem();
  const isMobile = useUIStore((state) => state.isMobile);
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const options = offersGlobal ? [{ id: GLOBAL_ID, path: GLOBAL_TARGET, label: t('settings.common.scope.global') }, ...projects] : projects;
  const selected = options.find((option) => option.path === value) ?? unlisted;
  const choose = (id: string) => {
    const option = options.find((candidate) => candidate.id === id);
    if (option) onChange(option.path);
  };
  const shown = selected ? <ProjectLabel project={selected} theme={currentTheme} /> : <span className="text-muted-foreground">{placeholder}</span>;

  if (isMobile) {
    return (
      <div className={className}>
        <button
          type="button"
          aria-label={label}
          title={title}
          aria-haspopup="dialog"
          aria-expanded={sheetOpen}
          disabled={disabled}
          onClick={() => setSheetOpen(true)}
          className={cn(dropdownTriggerVariants({ size: 'touch' }), 'w-full min-w-0')}
        >
          <span className="min-w-0 flex-1 truncate typography-ui-label font-medium">{shown}</span>
          <Icon name="arrow-down-s" className="size-4 opacity-50" />
        </button>
        <ProjectPickerSheet
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          projects={options}
          selectedProjectId={selected?.id ?? ''}
          onSelectProject={choose}
          theme={currentTheme}
          title={t('settings.shared.projectSelector.sheetTitle')}
          searchPlaceholder={t('settings.shared.projectSelector.searchPlaceholder')}
        />
      </div>
    );
  }

  return (
    <div className={className}>
      <Select value={selected?.id ?? ''} onValueChange={choose} disabled={disabled}>
        <SelectTrigger className="w-full" aria-label={label} title={title}>
          <SelectValue>{shown}</SelectValue>
        </SelectTrigger>
        <SelectContent fitContent>
          {options.map((option) => (
            <SelectItem key={option.id} value={option.id} className="max-w-[24rem] truncate">
              <ProjectLabel project={option} theme={currentTheme} />
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
