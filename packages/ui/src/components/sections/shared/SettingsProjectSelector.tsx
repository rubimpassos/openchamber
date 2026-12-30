import React from 'react';
import { SettingsTargetAreaContext, SettingsTargetSelection, useSettingsTarget } from '@/lib/settings/machine-target';
import { locationOf } from '@/lib/locations/location';
import { useNodesStore } from '@/lib/locations/nodes-store';
import { isVSCodeRuntime } from '@/lib/desktop';
import { useI18n } from '@/lib/i18n';
import { useLocalProjects } from '@/hooks/useLocalProjects';
import { ProjectSelect } from './ProjectSelect';
import { GLOBAL_TARGET } from './projectTarget';

export const SettingsProjectSelector: React.FC<{ className?: string }> = ({ className }) => {
  const { t } = useI18n();
  const localProjects = useLocalProjects();
  const area = React.useContext(SettingsTargetAreaContext);
  const target = useSettingsTarget(area);
  const node = useNodesStore((state) => target.machine ? state.nodes.get(target.machine) : null);
  const select = React.useContext(SettingsTargetSelection);
  if (isVSCodeRuntime() || (!target.directories.length && !target.directory)) return null;

  const checkout = (path: string) => ({
    id: path, path, label: node?.projects.find((project) => project.directory === path)?.name || locationOf(path).path,
  });
  const projects = target.machine
    ? [...new Set(target.directories)].map(checkout)
    : localProjects;

  return (
    <ProjectSelect
      className={className}
      value={target.directory ?? GLOBAL_TARGET}
      onChange={(path) => select?.(area, target.machine, path || null)}
      projects={projects}
      unlisted={target.directory ? checkout(target.directory) : undefined}
      label={t('settings.shared.projectSelector.switchProjectAria')}
      title={t('settings.shared.projectSelector.switchProjectTitle')}
    />
  );
};
