import React from 'react';

import {
  changeCloudAgents, readCloudAgents, readCloudProjects, refreshCloudEnvironments,
  type CloudAgentsChange, type CloudAgentsChoices, type CloudAgentsSettings, type CloudProject,
} from '@/lib/cloud-agents/api';
import { reportSettingsSaveState } from '@/lib/persistence';

export function useCloudAgents() {
  const [settings, setSettings] = React.useState<CloudAgentsSettings | null>(null);
  const [error, setError] = React.useState<Error | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    const controller = new AbortController();
    readCloudAgents(controller.signal).then(setSettings, (reason: Error) => {
      if (!controller.signal.aborted) setError(reason);
    });
    return () => controller.abort();
  }, []);

  const run = async (work: () => Promise<CloudAgentsChoices>): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setError(null);
    reportSettingsSaveState('saving');
    try {
      const choices = await work();
      setSettings((current) => current && { ...current, ...choices });
      reportSettingsSaveState('saved');
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason : new Error(String(reason)));
      reportSettingsSaveState('error');
      return false;
    } finally {
      setBusy(false);
    }
  };

  return {
    settings,
    error,
    busy,
    change: (change: CloudAgentsChange) => run(() => changeCloudAgents(change)),
    refreshEnvironments: () => run(refreshCloudEnvironments),
  };
}

export function useCloudProjects() {
  const [projects, setProjects] = React.useState<CloudProject[] | null>(null);
  const [loadFailed, setLoadFailed] = React.useState(false);

  React.useEffect(() => {
    const controller = new AbortController();
    readCloudProjects(controller.signal).then(setProjects, () => {
      if (!controller.signal.aborted) setLoadFailed(true);
    });
    return () => controller.abort();
  }, []);

  const applyEnvironment = (directory: string, environmentId: string | null) => {
    setProjects((current) => current?.map((project) => (project.directory === directory ? { ...project, environmentId } : project)) ?? null);
  };

  return { projects, loadFailed, applyEnvironment };
}
