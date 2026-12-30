import React from 'react';
import { ProjectSelect, ProjectTargetLabel } from '@/components/sections/shared/ProjectSelect';
import { GLOBAL_TARGET } from '@/components/sections/shared/projectTarget';
import { SETTINGS_HELPER_CLASS } from '@/components/sections/shared/SettingsSection';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import type { useLocalProjects } from '@/hooks/useLocalProjects';
import { useI18n } from '@/lib/i18n';
import { cn, formatDirectoryName } from '@/lib/utils';
import type { connectionUse, McpUse } from './protectedMcpUse';

type Props = {
  readonly use: ReturnType<typeof connectionUse>;
  readonly projects: ReturnType<typeof useLocalProjects>;
  readonly onChange: (use: McpUse) => void;
  readonly disabled: boolean;
};

export function McpUseFields({ use, projects, onChange, disabled }: Props) {
  const { t, locale } = useI18n();
  const { everywhere, directories, except, others, taken } = use;
  const nameOf = ({ label, path }: (typeof projects)[number]) => label?.trim() || formatDirectoryName(path);
  const chosen = projects.filter(({ path }) => directories.includes(path));
  const linked = everywhere ? [null] : chosen;
  const exceptions = new Intl.ListFormat(locale, { type: 'conjunction' }).format(projects.filter(({ path }) => except.includes(path)).map(nameOf));
  const available = projects.filter((project) => everywhere || !chosen.includes(project)).map((project) => others.includes(project.path)
    ? { ...project, label: `${nameOf(project)} · ${t('settings.mcp.use.otherConnection')}` } : project);
  const add = (path: string) => onChange(path === GLOBAL_TARGET ? { everywhere: true, directories: [] }
    : { everywhere: false, directories: everywhere ? [path] : [...directories, path] });
  const remove = (path: string) => onChange({ everywhere: false, directories: path === GLOBAL_TARGET ? [] : directories.filter((entry) => entry !== path) });
  const offersGlobal = !everywhere && !taken;
  return (
    <div className="max-w-sm space-y-2">
      {linked.length ? (
        <ul>
          {linked.map((project) => (
            <li key={project?.path ?? GLOBAL_TARGET} className="flex min-h-8 items-center justify-between gap-2 typography-ui-label text-foreground">
              <span className="min-w-0">
                <span className="flex min-w-0"><ProjectTargetLabel project={project} /></span>
                {project === null && exceptions ? <span className={cn(SETTINGS_HELPER_CLASS, 'block')}>{t('settings.mcp.use.except', { projects: exceptions })}</span> : null}
              </span>
              <Button
                variant="ghost" size="icon" className="size-7 shrink-0 text-muted-foreground hover:text-foreground pointer-coarse:size-9" disabled={disabled}
                aria-label={project ? t('settings.mcp.use.remove', { project: nameOf(project) }) : t('settings.mcp.protected.action.stopEverywhere')}
                onClick={() => remove(project?.path ?? GLOBAL_TARGET)}
              >
                <Icon name="close" className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {available.length || offersGlobal ? (
        <ProjectSelect
          value={null} onChange={add} projects={available} offersGlobal={offersGlobal} disabled={disabled} label={t('settings.mcp.use.title')}
          placeholder={t(everywhere ? 'settings.mcp.use.only' : linked.length ? 'settings.mcp.use.another' : 'settings.mcp.use.choose')}
        />
      ) : null}
      {taken ? <p className={SETTINGS_HELPER_CLASS}>{t('settings.mcp.use.taken')}</p> : null}
    </div>
  );
}
