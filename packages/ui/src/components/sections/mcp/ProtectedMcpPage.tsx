import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button, ButtonFeedback } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/components/ui';
import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import { SettingsBackButton, SettingsCardPill } from '@/components/sections/shared/SettingsCards';
import { SettingsSection, SettingsFieldRow, SettingsChipGroup, SettingsCheckboxRow, SETTINGS_HELPER_CLASS } from '@/components/sections/shared/SettingsSection';
import { useLocalProjects } from '@/hooks/useLocalProjects';
import { useMcpStatusElsewhere } from '@/hooks/useMcpStatusElsewhere';
import { useMcpTools } from '@/hooks/useMcpTools';
import { useI18n } from '@/lib/i18n';
import { formatDirectoryName } from '@/lib/utils';
import { useMcpStore } from '@/stores/useMcpStore';
import { useIntegrationPolicyBlock } from '@/components/sections/shared/useIntegrationPolicyBlock';
import { normalizeMcpServerName } from './mcpDraft';
import { McpAdvancedSection } from './McpAdvancedSection';
import { McpActionsMenu, McpStatusLabel } from './McpServerControls';
import { McpDetailTabs, type McpDetailTab } from './McpDetailTabs';
import { McpScopeSelect } from './McpScopeSelect';
import { McpToolsSection } from './McpToolsSection';
import { McpUseFields } from './McpUseFields';
import { describeMcpServer, MCP_STATE_LABELS, mcpServerHost, protectedServerState, readMcpStatusError } from './mcpServerState';
import { protectedScopeAvailability, setProtectedConnectionUse, type ProtectedConnectionView } from './protectedMcp';
import { protectedCards, turnOnAction } from './protectedMcpCards';
import { connectionUse, liveSelection, usedInProject, type McpUse } from './protectedMcpUse';
import { matchesField, type ProtectedPageProps } from './protectedMcpPageTypes';
import { useProtectedPageState } from './protectedMcpPageState';
import { useProtectedPageActions } from './protectedMcpPageActions';
import { ProtectedMcpCredentials } from './protectedMcpOAuth';
import { ProtectedMcpDefinitionFields } from './protectedMcpDefinitionFields';
import { ProtectedMcpPolicyFields } from './protectedMcpPolicyFields';

const hasStoredCredentials = (view: ProtectedConnectionView): boolean =>
  view.oauth?.authorized === true || view.awsSso?.authorized === true || Object.values(view.secrets).some((secret) => secret.set);

/** Only redacted views and selection ids enter shared state. */
export function ProtectedMcpPage(props: ProtectedPageProps) {
  const { mode, directory, protectedMcp } = props;
  const { locale, t } = useI18n();
  const state = useProtectedPageState(mode);
  const { id } = state;
  const status = protectedMcp.state.kind === 'ready' ? protectedMcp.state.status : null;
  const service = status?.service.state === 'available' ? status.service.status : null;
  const { projects } = protectedMcp;
  const cards = React.useMemo(() => status && service && id
    ? protectedCards(status, service.connections, projects).filter((card) => card.connection.id === id) : [], [id, projects, service, status]);
  const uses = React.useMemo(() => projects && id
    ? [...new Set(cards.map((card) => card.name))].map((name) => connectionUse(projects, name, id)) : [], [cards, id, projects]);
  const live = React.useMemo(() => liveSelection(status, projects, uses, id, directory), [directory, id, projects, status, uses]);
  const [tab, setTab] = React.useState<McpDetailTab>('general');
  const [advancedOpen, setAdvancedOpen] = React.useState(false);
  const actions = useProtectedPageActions(props, state, live, () => { setTab('advanced'); setAdvancedOpen(true); });
  const { saved, form, setForm, failure, conflict, busy, confirm, setConfirm, rootRef, recordFailure, load } = state;
  const { autosave, refreshRuntime, reconnectInUse, missing, controlsDisabled, canSave, configurationDirty, destinationDirty, typedSecrets,
    renewals, retypeLabels, leave, save, confirmAction, discard } = actions;
  const runtimeStatus = useMcpStore((store) => store.getStatusForDirectory(live.directory));
  const runtimeDiagnostics = useMcpStore((store) => store.getDiagnosticForDirectory(live.directory));
  const isBlocked = useIntegrationPolicyBlock(live.directory);
  const availability = protectedScopeAvailability(protectedMcp.state);
  const protectionKey = service?.enforcement.status ?? 'unverified';
  const protectionKeys = {
    protected: ['settings.mcp.protected.enforcement.protected', 'settings.mcp.protected.enforcement.protectedInfo'],
    unverified: ['settings.mcp.protected.enforcement.unverified', 'settings.mcp.protected.enforcement.unverifiedInfo'],
    unprotected: ['settings.mcp.protected.enforcement.unprotected', 'settings.mcp.protected.enforcement.unprotectedInfo'],
  } as const;
  const liveStatus = (name: string) => runtimeStatus[name]?.status.status ?? runtimeDiagnostics[name]?.status;
  const shown = cards.find((card) => live.names.includes(card.name)) ?? cards[0];
  const turnOn = shown ? turnOnAction(shown, status, directory) : null;
  const inUse = shown !== undefined && !turnOn && live.names.includes(shown.name);
  const serverState = saved ? protectedServerState(
    { connection: saved, use: inUse ? 'project' : shown?.use ?? 'unused' },
    { effective: inUse, blocked: shown ? isBlocked(`mcp:${shown.name}`) : false, status: shown ? liveStatus(shown.name) : undefined },
  ) : 'unknown';
  const runtimeError = serverState === 'failed' && shown
    ? readMcpStatusError(runtimeStatus[shown.name]) || runtimeDiagnostics[shown.name]?.error || t('settings.mcp.page.status.description.failedDefault') : null;
  useMcpStatusElsewhere(live.directory, directory);
  const localProjects = useLocalProjects();
  const shownUse = uses.find(({ name }) => name === shown?.name);
  const tools = useMcpTools({
    server: shown?.name ?? null, directory: live.directory, state: serverState,
    use: {
      everywhere: shownUse?.everywhere ?? false,
      directories: shownUse ? localProjects.map(({ path }) => path).filter((path) => usedInProject(shownUse, path)) : [],
    },
  });
  const [savingUse, setSavingUse] = React.useState(false);
  const applyUse = async (name: string, { everywhere, directories }: McpUse) => {
    if (!id) return;
    setSavingUse(true);
    try {
      const notUpdated = await setProtectedConnectionUse(id, { name, everywhere, directories });
      if (notUpdated.length) toast.warning(t('settings.mcp.use.notUpdated', { projects: new Intl.ListFormat(locale, { type: 'conjunction' }).format(notUpdated.map((path) => formatDirectoryName(path))) }));
      await protectedMcp.reload();
      refreshRuntime();
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      toast.error(recordFailure(error));
    } finally { setSavingUse(false); }
  };
  const turnOnServer = () => {
    if (!turnOn) return;
    if (turnOn.id === 'use-everywhere') {
      void applyUse(turnOn.name, { everywhere: true, directories: [] });
      return;
    }
    void protectedMcp.change(turnOn.name, turnOn.request).then(refreshRuntime).catch((error) => { if (!(error instanceof Error)) throw error; toast.error(recordFailure(error)); });
  };
  const switchServer = (enabled: boolean) => {
    if (enabled) turnOnServer();
    if (enabled === form.enabled) return;
    setForm({ ...form, enabled });
    autosave.requestSave();
  };
  const [reconnecting, setReconnecting] = React.useState(false);
  const reconnect = async () => {
    if (!saved || reconnecting) return;
    setReconnecting(true);
    await reconnectInUse(saved);
    setReconnecting(false);
  };
  const url = saved?.editable.transport === 'http' ? saved.editable.http.url : undefined;
  const described = saved ? describeMcpServer(shown?.name ?? saved.name, url) : null;
  const summary = described?.account ? t(described.account.key, described.account.inputs) : url ? mcpServerHost(url) : t('settings.mcp.list.localCommand');
  const fromCatalog = described?.catalog === true && saved?.credential !== 'missing';
  const typeRow = <SettingsFieldRow label={t('settings.mcp.protectedPage.type')}><SettingsChipGroup value={form.transport} onChange={(transport) => setForm({ ...form, transport })} options={[
    { value: 'stdio', label: t('settings.mcp.page.connection.kindCommand') }, { value: 'http', label: t('settings.mcp.page.connection.kindLink') },
  ]} /></SettingsFieldRow>;
  const definitionFields = <ProtectedMcpDefinitionFields form={form} setForm={setForm} failure={failure} revision={saved?.revision} missing={missing} leading={mode.kind === 'edit' ? typeRow : null} />;
  const policyFields = <>
    <ProtectedMcpPolicyFields form={form} setForm={setForm} failure={failure} onCommit={autosave.requestSave} disabled={controlsDisabled}
      control={mode.kind === 'create' ? 'checkbox' : 'switch'} toolNames={tools.tools.map((tool) => tool.name)} />
    <SettingsSection contentClassName="space-y-2">
      <SettingsCardPill tone={protectionKey === 'protected' ? 'neutral' : 'warning'}><Icon name="lock" className="inline size-3 me-1" />{t(protectionKeys[protectionKey][0])}</SettingsCardPill>
      <p className={SETTINGS_HELPER_CLASS}>{t(protectionKeys[protectionKey][1])}</p>
      {mode.kind === 'edit' && service?.administration === 'shared' ? <p className={SETTINGS_HELPER_CLASS}>{t('settings.mcp.page.scope.sharedAdministration')}</p> : null}
    </SettingsSection>
  </>;

  return <SettingsPageLayout title={mode.kind === 'create' ? t('settings.mcp.page.header.newServer') : described?.title ?? id}
    titleLeading={<SettingsBackButton label={t('settings.mcp.page.back')} onClick={leave} />}
    titleAccessory={serverState === 'unknown' ? null : <McpStatusLabel tone={MCP_STATE_LABELS[serverState].tone}>{t(MCP_STATE_LABELS[serverState].key)}</McpStatusLabel>}
    description={saved ? summary : undefined}
    headerEnd={saved ? <McpActionsMenu label={t('settings.mcp.grid.actionsAria', { name: saved.name })} disabled={controlsDisabled || conflict} actions={[
      ...(hasStoredCredentials(saved) && state.signInState.flow.kind === 'idle' && !configurationDirty && !typedSecrets
        ? [{ label: t('settings.mcp.protectedPage.actions.forget'), icon: 'lock-unlock' as const, onSelect: () => setConfirm('revoke') }] : []),
      { label: t('settings.mcp.protectedPage.actions.delete'), icon: 'delete-bin', destructive: true, onSelect: () => setConfirm('delete') },
    ]} /> : undefined}
    onBlurCapture={autosave.onBlurCapture}>
    {mode.kind === 'edit' && saved ? <McpDetailTabs active={tab} onSelect={setTab} tools={tools.kind !== 'unsupported'} /> : null}
    <div ref={rootRef}>
      {failure && !failure.field ? <p role="alert" className="typography-meta text-[var(--status-error-text)] pb-4">{failure.message}</p> : null}
      {conflict || (id && !saved && failure) ? <Button variant="outline" size="sm" onClick={() => void load()} disabled={busy}>{t('settings.mcp.protectedPage.actions.reload')}</Button> : null}
      {id && !saved ? <p className={SETTINGS_HELPER_CLASS}>{failure ? '' : t('settings.mcp.protectedPage.loading')}</p> : <>
        {runtimeError && tab !== 'advanced' ? <div role="alert" className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[color-mix(in_srgb,var(--status-error)_8%,transparent)] p-3">
          <p dir="auto" className="min-w-0 flex-1 basis-60 typography-meta text-foreground wrap-anywhere">{runtimeError}</p>
          <Button variant="outline" size="sm" onClick={() => void reconnect()} disabled={reconnecting || controlsDisabled} aria-busy={reconnecting}><ButtonFeedback state={reconnecting ? 'pending' : null}>{t('settings.providers.page.actions.tryAgain')}</ButtonFeedback></Button>
        </div> : null}
        <div hidden={tab === 'advanced' || (tab === 'tools' && serverState !== 'needs_sign_in' && state.signInState.flow.kind === 'idle')} className="pb-10 empty:hidden">
          <ProtectedMcpCredentials state={state} actions={actions} reloadProtected={protectedMcp.reload} />
        </div>
        {tab === 'tools' && shown ? <div><McpToolsSection server={shown.name} catalog={tools} /></div> : null}
        <fieldset disabled={controlsDisabled} className="min-w-0">
          {mode.kind === 'create' ? <>
            <SettingsSection title={t('settings.mcp.page.server.title')} divider={false} contentClassName="space-y-4" titleAccessory={<span aria-hidden className="h-6" />}>
              <div>
                <div data-protected-field="name">
                  <SettingsFieldRow label={t('settings.mcp.page.server.name')} controlClassName="flex-wrap @xl:w-auto @xl:flex-1">
                    <Input value={form.name} onChange={(event) => setForm({ ...form, name: normalizeMcpServerName(event.target.value) })}
                      placeholder={t('settings.mcp.page.server.namePlaceholder')} aria-label={t('settings.mcp.page.server.name')}
                      aria-invalid={matchesField(failure, 'name') || undefined} dir="ltr" className="h-7 w-48 min-w-0 max-w-full shrink font-mono px-2" />
                    <McpScopeSelect value={mode.scope} onChange={mode.onScopeChange} projectLocal={mode.projectLocal} directory={directory} protectedCredentials />
                  </SettingsFieldRow>
                  {matchesField(failure, 'name') ? <p role="alert" className="typography-meta text-[var(--status-error-text)]">{failure?.message}</p> : null}
                </div>
                <SettingsCheckboxRow control="checkbox" checked onChange={() => mode.onUnprotect(form.name, form.transport)} disabled={controlsDisabled} settingsItem="mcp.protect"
                  label={t('settings.mcp.page.server.protect')} ariaLabel={t('settings.mcp.page.server.protect')}
                  info={t('settings.mcp.page.scope.protectedInfo')}
                  description={service?.administration === 'shared' ? t('settings.mcp.page.scope.sharedAdministration') : undefined} />
              </div>
              {typeRow}
            </SettingsSection>
            {definitionFields}
            <McpAdvancedSection open={advancedOpen} onOpenChange={setAdvancedOpen}>{policyFields}</McpAdvancedSection>
          </> : null}
          {mode.kind === 'edit' && tab === 'general' ? <>
          <SettingsSection title={t('settings.mcp.page.server.title')} contentClassName="space-y-4">
            <SettingsFieldRow label={t('settings.mcp.protectedPage.enabled')}><Switch checked={form.enabled && !turnOn} aria-label={t('settings.mcp.protectedPage.enabled')} onCheckedChange={switchServer} /></SettingsFieldRow>
            {form.transport === 'stdio' && form.command.kind === 'package' ? <p className={SETTINGS_HELPER_CLASS}>{t(saved?.runtime === 'installing' ? 'settings.mcp.protectedPage.runtime.installing' : saved?.runtime === 'ready' ? 'settings.mcp.protectedPage.runtime.ready' : saved?.runtime === 'failed' ? 'settings.mcp.protectedPage.runtime.failed' : 'settings.mcp.protectedPage.runtime.missing')}</p> : null}
          </SettingsSection>
          {uses.map((use) => <SettingsSection key={use.name} settingsItem="mcp.use"
            title={uses.length > 1 ? `${t('settings.mcp.use.title')} · ${use.name}` : t('settings.mcp.use.title')}>
            <McpUseFields use={use} onChange={(next) => void applyUse(use.name, next)} projects={localProjects} disabled={savingUse || controlsDisabled} />
          </SettingsSection>)}
          {fromCatalog ? null : definitionFields}
          </> : null}
          {mode.kind === 'edit' && tab === 'advanced' ? <>{fromCatalog ? definitionFields : null}{policyFields}</> : null}
        </fieldset>
        {saved && (destinationDirty || typedSecrets) ? <div className="space-y-3 pt-6 pb-6" data-protected-save>
          <p className={SETTINGS_HELPER_CLASS}>{t(destinationDirty ? 'settings.mcp.protectedPage.save.destination' : 'settings.mcp.protectedPage.save.credentials')}</p>
          {renewals.length ? <p className="typography-meta text-[var(--status-warning-text)]">{t('settings.mcp.protectedPage.save.retype', { labels: retypeLabels })}</p> : null}
          {destinationDirty && (form.oauth.enabled || form.awsSso) ? <p className={SETTINGS_HELPER_CLASS}>{t('settings.mcp.protectedPage.save.signInAgain')}</p> : null}
          <div className="flex items-center gap-2"><Button size="sm" onClick={() => void save()} disabled={!canSave}>{t('settings.mcp.protectedPage.actions.save')}</Button><Button variant="ghost" size="sm" disabled={busy} onClick={() => void discard()}>{t('settings.mcp.protectedPage.actions.discard')}</Button></div>
        </div> : null}
        {mode.kind === 'create' ? <div className="flex items-center gap-2 pt-6 pb-8">
          <Button size="sm" onClick={() => void save()} disabled={!canSave || !availability.visible || availability.disabledReason !== null}>{t(busy ? 'settings.common.actions.saving' : 'settings.common.actions.create')}</Button><Button variant="ghost" size="sm" onClick={leave} disabled={busy}>{t('settings.common.actions.cancel')}</Button>
        </div> : null}
      </>}
    </div>
    <Dialog open={confirm !== null} onOpenChange={(open) => { if (!open && !busy) setConfirm(null); }}><DialogContent className="max-w-md"><DialogHeader>
      <DialogTitle>{t(confirm === 'delete' ? 'settings.mcp.protected.delete.title' : 'settings.mcp.protectedPage.forget.title', { name: saved?.name ?? '' })}</DialogTitle>
      <DialogDescription>{t(confirm === 'delete' ? 'settings.mcp.protected.delete.description' : 'settings.mcp.protectedPage.forget.description')}</DialogDescription>
    </DialogHeader><DialogFooter><Button variant="outline" disabled={busy} onClick={() => setConfirm(null)}>{t('settings.common.actions.cancel')}</Button><Button variant="destructive" disabled={busy} onClick={() => void confirmAction()}>{t(confirm === 'delete' ? 'settings.common.actions.delete' : 'settings.mcp.protectedPage.actions.forget')}</Button></DialogFooter></DialogContent></Dialog>
  </SettingsPageLayout>;
}
