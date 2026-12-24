import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { SettingsInlineLink } from '@/components/sections/classification/JevAccessNote';
import {
  SettingsCheckboxRow, SettingsControlGroup, SettingsFieldRow, SettingsSection,
  SETTINGS_HELPER_CLASS, SETTINGS_ICON_BUTTON_CLASS, SETTINGS_SELECT_ROW_TRIGGER_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useCloudAgents, useCloudProjects } from '@/hooks/useCloudAgents';
import { resolveEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { showTerminalOverSettings, useRunInTerminal } from '@/hooks/useRunInTerminal';
import { CloudAgentsRequestError, type CloudAgentsSettings as Settings, type CloudProject } from '@/lib/cloud-agents/api';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { openExternalUrl } from '@/lib/url';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useEnterpriseMode, useEnterprisePolicyStore } from '@/stores/useEnterprisePolicyStore';
import { useUIStore } from '@/stores/useUIStore';

const INSTALL_URL = 'https://code.claude.com/docs/en/setup';
const CLOUD_URL = 'https://claude.ai/code';
const GITHUB_APP_URL = 'https://github.com/apps/claude';
const SIGN_IN_COMMAND = 'claude auth login';
const CONNECT_GITHUB_COMMAND = 'claude "/web-setup"';
const DEFAULT = 'default';
const MODELS = [
  { id: 'opus', name: 'Opus' },
  { id: 'sonnet', name: 'Sonnet' },
  { id: 'haiku', name: 'Haiku' },
];
const WARNING_CLASS = 'typography-meta text-[var(--status-warning-text)]';

const ERROR_KEYS = new Map<string | undefined, I18nKey>([
  ['claude_missing', 'settings.cloudAgents.signIn.missing'],
  ['claude_signed_out', 'settings.cloudAgents.signIn.signedOut'],
  ['claude_unreachable', 'settings.cloudAgents.error.unreachable'],
]);

type Environments = NonNullable<Settings['environments']>;

const RunCommandLink: React.FC<{ command: string; directory?: string; children: React.ReactNode }> = ({ command, directory, children }) => {
  const { run } = useRunInTerminal();
  const start = async () => {
    const folder = directory ?? resolveEffectiveDirectory() ?? useDirectoryStore.getState().homeDirectory;
    if (await run({ directory: folder, command, shell: useUIStore.getState().terminalShell })) showTerminalOverSettings(folder);
  };
  return <SettingsInlineLink onClick={() => void start()}>{children}</SettingsInlineLink>;
};

const Failure: React.FC<{ message: string; reason: string }> = ({ message, reason }) => (
  <div role="status" className="typography-meta text-destructive">
    <p>{message}</p>
    <p dir="ltr" className="whitespace-pre-wrap break-words text-muted-foreground">{reason}</p>
  </div>
);

const SignInLine: React.FC<{ signIn: Settings['signIn'] }> = ({ signIn }) => {
  const { t } = useI18n();
  if (signIn.state === 'ready') {
    return signIn.account ? <p className={SETTINGS_HELPER_CLASS}>{t('settings.cloudAgents.signIn.ready', { account: signIn.account })}</p> : null;
  }
  if (signIn.state === 'unreachable') return <Failure message={t('settings.cloudAgents.error.unreachable')} reason={signIn.reason} />;
  if (signIn.state === 'missing') {
    return (
      <p className={WARNING_CLASS}>
        {t('settings.cloudAgents.signIn.missing')}{' '}
        <SettingsInlineLink onClick={() => void openExternalUrl(INSTALL_URL)}>{t('settings.cloudAgents.signIn.install')}</SettingsInlineLink>
      </p>
    );
  }
  return (
    <p className={WARNING_CLASS}>
      {t(signIn.state === 'unsupported' ? 'settings.cloudAgents.signIn.unsupported' : 'settings.cloudAgents.signIn.signedOut')}{' '}
      <RunCommandLink command={SIGN_IN_COMMAND}>{t('settings.cloudAgents.signIn.action')}</RunCommandLink>
    </p>
  );
};

const RepositoryName: React.FC<{ children: string }> = ({ children }) => (
  <span dir="ltr" title={children} className="inline-block max-w-full oc-truncate align-bottom">{children}</span>
);

const ProjectWarnings: React.FC<{ project: CloudProject }> = ({ project }) => {
  const { t } = useI18n();
  const { repository, reachable, mainBranch } = project;
  return (
    <>
      {reachable === false && (
        <p className={WARNING_CLASS}>
          {t('settings.cloudAgents.project.unreachable')}{' '}
          <RunCommandLink command={CONNECT_GITHUB_COMMAND} directory={project.directory}>{t('settings.cloudAgents.project.connect')}</RunCommandLink>
          {' · '}
          <SettingsInlineLink onClick={() => void openExternalUrl(GITHUB_APP_URL)}>{t('settings.cloudAgents.project.installApp')}</SettingsInlineLink>
        </p>
      )}
      {mainBranch?.protected === false && (
        <p className={WARNING_CLASS}>
          {t('settings.cloudAgents.project.unprotected', { branch: mainBranch.name })}{' '}
          <SettingsInlineLink onClick={() => void openExternalUrl(`https://github.com/${repository}/settings/rules`)}>{t('settings.cloudAgents.project.protect')}</SettingsInlineLink>
        </p>
      )}
      {(mainBranch?.protected ?? null) === null && <p className={SETTINGS_HELPER_CLASS}>{t('settings.cloudAgents.project.protectionUnknown')}</p>}
    </>
  );
};

const CloudProjects: React.FC<{ environments: Environments; busy: boolean; onChange: (project: { directory: string; environmentId: string | null }) => Promise<boolean> }> = ({ environments, busy, onChange }) => {
  const { t } = useI18n();
  const { projects, loadFailed, applyEnvironment } = useCloudProjects();
  const choose = async (directory: string, environmentId: string | null) => {
    if (await onChange({ directory, environmentId })) applyEnvironment(directory, environmentId);
  };
  return (
    <SettingsControlGroup title={t('settings.cloudAgents.projects.title')} info={t('settings.cloudAgents.projects.info')} settingsItem="machines.cloud-projects" contentClassName="space-y-3">
      {loadFailed && <p role="status" className="typography-meta text-destructive">{t('settings.cloudAgents.projects.loadFailed')}</p>}
      {!loadFailed && projects === null && <p role="status" className={SETTINGS_HELPER_CLASS}>{t('settings.cloudAgents.projects.loading')}</p>}
      {projects?.length === 0 && <p className={SETTINGS_HELPER_CLASS}>{t('settings.cloudAgents.projects.empty')}</p>}
      {projects?.map((project) => (
        <div key={project.repository} className="space-y-0.5">
          {environments.length > 1 ? (
            <SettingsFieldRow label={<RepositoryName>{project.repository}</RepositoryName>}>
              <Select value={project.environmentId ?? DEFAULT} disabled={busy} onValueChange={(value) => void choose(project.directory, value === DEFAULT ? null : value)}>
                <SelectTrigger className={SETTINGS_SELECT_ROW_TRIGGER_CLASS} aria-label={t('settings.cloudAgents.project.environment', { project: project.repository })}>
                  <SelectValue>{environments.find(({ id }) => id === project.environmentId)?.name ?? t('settings.cloudAgents.project.defaultEnvironment')}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={DEFAULT}>{t('settings.cloudAgents.project.defaultEnvironment')}</SelectItem>
                  {environments.map(({ id, name }) => <SelectItem key={id} value={id}>{name}</SelectItem>)}
                </SelectContent>
              </Select>
            </SettingsFieldRow>
          ) : (
            <p className="typography-ui-label"><RepositoryName>{project.repository}</RepositoryName></p>
          )}
          <ProjectWarnings project={project} />
        </div>
      ))}
    </SettingsControlGroup>
  );
};

export const CloudAgentsSection: React.FC = () => {
  const policyKnown = useEnterprisePolicyStore((state) => state.status === 'known');
  const enterpriseMode = useEnterpriseMode();
  return policyKnown && !enterpriseMode ? <CloudAgentsSettings /> : null;
};

const CloudAgentsSettings: React.FC = () => {
  const { t } = useI18n();
  const { settings, error, busy, change, refreshEnvironments } = useCloudAgents();

  const signedIn = settings?.signIn.state === 'ready';
  const enabled = settings?.enabled === true;
  const environments = settings?.environments ?? [];
  const model = MODELS.find(({ id }) => id === settings?.model);
  const errorKey = error instanceof CloudAgentsRequestError ? ERROR_KEYS.get(error.code) : undefined;

  return (
    <SettingsSection title={t('settings.cloudAgents.title')} info={t('settings.cloudAgents.info')} settingsItem="machines.cloud" contentClassName="space-y-4">
      <SettingsCheckboxRow
        checked={enabled}
        disabled={settings === null || busy || (!signedIn && !enabled && settings.signIn.state !== 'unreachable')}
        onChange={(next) => void change({ enabled: next })}
        label={t('settings.cloudAgents.enable')}
        ariaLabel={t('settings.cloudAgents.enable')}
        footer={settings ? <SignInLine signIn={settings.signIn} /> : undefined}
      />
      {busy && !enabled && <p role="status" className={SETTINGS_HELPER_CLASS}>{t('settings.cloudAgents.environment.reading')}</p>}
      {error && <Failure message={t(errorKey ?? (settings ? 'settings.cloudAgents.error.saveFailed' : 'settings.cloudAgents.error.loadFailed'))} reason={error.message} />}
      {enabled && signedIn && (
        <>
          <div>
            <SettingsFieldRow label={t('settings.cloudAgents.environment.label')} info={t('settings.cloudAgents.environment.info')} settingsItem="machines.cloud-environment">
              <Select value={settings.environmentId ?? undefined} disabled={busy} onValueChange={(environmentId) => void change({ environmentId })}>
                <SelectTrigger className={SETTINGS_SELECT_ROW_TRIGGER_CLASS} aria-label={t('settings.cloudAgents.environment.label')}>
                  <SelectValue>{environments.find(({ id }) => id === settings.environmentId)?.name}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {environments.map(({ id, name }) => <SelectItem key={id} value={id}>{name}</SelectItem>)}
                </SelectContent>
              </Select>
              <Button type="button" size="sm" variant="ghost" className={SETTINGS_ICON_BUTTON_CLASS} disabled={busy} onClick={() => void refreshEnvironments()} aria-label={t('settings.cloudAgents.environment.refresh')} title={t('settings.cloudAgents.environment.refresh')}>
                <Icon name="refresh" className="size-4" />
              </Button>
              <span className="typography-meta"><SettingsInlineLink onClick={() => void openExternalUrl(CLOUD_URL)}>{t('settings.cloudAgents.environment.manage')}</SettingsInlineLink></span>
            </SettingsFieldRow>
            <SettingsFieldRow label={t('settings.cloudAgents.model.label')} info={t('settings.cloudAgents.model.info')} settingsItem="machines.cloud-model">
              <Select value={settings.model ?? DEFAULT} disabled={busy} onValueChange={(value) => void change({ model: value === DEFAULT ? null : value })}>
                <SelectTrigger className={SETTINGS_SELECT_ROW_TRIGGER_CLASS} aria-label={t('settings.cloudAgents.model.label')}>
                  <SelectValue>{model?.name ?? t('settings.cloudAgents.model.default')}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={DEFAULT}>{t('settings.cloudAgents.model.default')}</SelectItem>
                  {MODELS.map(({ id, name }) => <SelectItem key={id} value={id}>{name}</SelectItem>)}
                </SelectContent>
              </Select>
            </SettingsFieldRow>
          </div>
          <CloudProjects environments={environments} busy={busy} onChange={(project) => change({ project })} />
        </>
      )}
    </SettingsSection>
  );
};
