import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button, ButtonFeedback } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/components/ui';
import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import { SettingsBackButton, SettingsCardChip, SettingsCardPill } from '@/components/sections/shared/SettingsCards';
import { SettingsSection, SettingsFieldRow, SettingsChipGroup, SettingsCheckboxRow, SETTINGS_HELPER_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { useMcpStore } from '@/stores/useMcpStore';
import { useIntegrationPolicyBlock } from '@/components/sections/shared/useIntegrationPolicyBlock';
import { normalizeMcpServerName } from './mcpDraft';
import { McpAdvancedSection } from './McpAdvancedSection';
import { McpActionsMenu, McpStatusLabel } from './McpServerRow';
import { McpScopeSelect } from './McpScopeSelect';
import { describeMcpServer, MCP_STATE_LABELS, mcpServerHost, protectedServerState, readMcpStatusError } from './mcpServerState';
import { protectedScopeAvailability, type ProtectedConnectionView } from './protectedMcp';
import { PROTECTED_USE_LABEL_KEYS, protectedCards, selectionActions, turnOnAction } from './protectedMcpCards';
import { matchesField, type ProtectedPageProps } from './protectedMcpPageTypes';
import { useProtectedPageState } from './protectedMcpPageState';
import { useProtectedPageActions } from './protectedMcpPageActions';
import { ProtectedMcpCredentials } from './protectedMcpOAuth';
import { ProtectedMcpDefinitionFields } from './protectedMcpDefinitionFields';
import { ProtectedMcpPolicyFields } from './protectedMcpPolicyFields';

const summaryOf = (view: ProtectedConnectionView, t: ReturnType<typeof useI18n>['t']) => {
  const url = view.editable.transport === 'http' ? view.editable.http.url : undefined;
  const { title, account } = describeMcpServer(view.name, url);
  return { title, summary: account ? t(account.key, account.inputs) : url ? mcpServerHost(url) : t('settings.mcp.list.localCommand') };
};

const hasStoredCredentials = (view: ProtectedConnectionView): boolean =>
  view.oauth?.authorized === true || view.awsSso?.authorized === true || Object.values(view.secrets).some((secret) => secret.set);

/** Only redacted views and selection ids enter shared state. */
export function ProtectedMcpPage(props: ProtectedPageProps) {
  const { mode, directory, protectedMcp } = props;
  const { t } = useI18n();
  const state = useProtectedPageState(mode);
  const actions = useProtectedPageActions(props, state);
  const { id, saved, form, setForm, failure, conflict, busy, confirm, setConfirm, rootRef, recordFailure, load } = state;
  const { autosave, refreshRuntime, reconnectInUse, missing, controlsDisabled, canSave, configurationDirty, destinationDirty, typedSecrets,
    renewals, retypeLabels, leave, save, confirmAction, discard } = actions;
  const runtimeStatus = useMcpStore((store) => store.getStatusForDirectory(directory));
  const runtimeDiagnostics = useMcpStore((store) => store.getDiagnosticForDirectory(directory));
  const isBlocked = useIntegrationPolicyBlock(directory);
  const availability = protectedScopeAvailability(protectedMcp.state);
  const status = protectedMcp.state.kind === 'ready' ? protectedMcp.state.status : null;
  const service = status?.service.state === 'available' ? status.service.status : null;
  const protectionKey = service?.enforcement.status ?? 'unverified';
  const protectionKeys = {
    protected: ['settings.mcp.protected.enforcement.protected', 'settings.mcp.protected.enforcement.protectedInfo'],
    unverified: ['settings.mcp.protected.enforcement.unverified', 'settings.mcp.protected.enforcement.unverifiedInfo'],
    unprotected: ['settings.mcp.protected.enforcement.unprotected', 'settings.mcp.protected.enforcement.unprotectedInfo'],
  } as const;
  const cards = status && service && id ? protectedCards(status, service.connections).filter((card) => card.connection.id === id) : [];
  const isEffective = (name: string) => {
    const selection = status?.selections?.effective[name];
    return selection?.connection === id && !selection.disabled;
  };
  const liveStatus = (name: string) => runtimeStatus[name]?.status.status ?? runtimeDiagnostics[name]?.status;
  const shown = cards.find((card) => isEffective(card.name)) ?? cards[0];
  const serverState = saved ? protectedServerState(
    { connection: saved, use: shown?.use ?? 'unused' },
    { effective: shown ? isEffective(shown.name) : false, blocked: shown ? isBlocked(`mcp:${shown.name}`) : false, status: shown ? liveStatus(shown.name) : undefined },
  ) : 'unknown';
  const runtimeError = serverState === 'failed' && shown
    ? readMcpStatusError(runtimeStatus[shown.name]) || runtimeDiagnostics[shown.name]?.error || t('settings.mcp.page.status.description.failedDefault') : null;
  const [advancedOpen, setAdvancedOpen] = React.useState(false);
  const advancedNeeded = saved?.credential === 'missing' || destinationDirty || typedSecrets || Boolean(failure?.field && failure.field !== 'oauth.address');
  if (advancedNeeded && !advancedOpen) setAdvancedOpen(true);
  const applySelection = (action: ReturnType<typeof selectionActions>[number]) => {
    void protectedMcp.change(action.name, action.request).then(refreshRuntime).catch((error) => { if (!(error instanceof Error)) throw error; toast.error(recordFailure(error)); });
  };
  const turnOn = shown ? turnOnAction(shown, status) : null;
  const switchServer = (enabled: boolean) => {
    if (enabled && turnOn) applySelection(turnOn);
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
  const described = saved ? summaryOf(saved, t) : null;
  const typeRow = <SettingsFieldRow label={t('settings.mcp.protectedPage.type')}><SettingsChipGroup value={form.transport} onChange={(transport) => setForm({ ...form, transport })} options={[
    { value: 'stdio', label: t('settings.mcp.page.connection.kindCommand') }, { value: 'http', label: t('settings.mcp.page.connection.kindLink') },
  ]} /></SettingsFieldRow>;

  return <SettingsPageLayout title={mode.kind === 'create' ? t('settings.mcp.page.header.newServer') : described?.title ?? id}
    titleLeading={<SettingsBackButton label={t('settings.mcp.page.back')} onClick={leave} />}
    titleAccessory={serverState === 'unknown' ? null : <McpStatusLabel tone={MCP_STATE_LABELS[serverState].tone}>{t(MCP_STATE_LABELS[serverState].key)}</McpStatusLabel>}
    description={described?.summary}
    headerEnd={saved ? <McpActionsMenu label={t('settings.mcp.grid.actionsAria', { name: saved.name })} disabled={controlsDisabled || conflict} actions={[
      ...(hasStoredCredentials(saved) && state.signInState.flow.kind === 'idle' && !configurationDirty && !typedSecrets
        ? [{ label: t('settings.mcp.protectedPage.actions.forget'), icon: 'lock-unlock' as const, onSelect: () => setConfirm('revoke') }] : []),
      { label: t('settings.mcp.protectedPage.actions.delete'), icon: 'delete-bin', destructive: true, onSelect: () => setConfirm('delete') },
    ]} /> : undefined}
    onBlurCapture={autosave.onBlurCapture}>
    <div ref={rootRef}>
      {failure && !failure.field ? <p role="alert" className="typography-meta text-[var(--status-error-text)] pb-4">{failure.message}</p> : null}
      {conflict || (id && !saved && failure) ? <Button variant="outline" size="sm" onClick={() => void load()} disabled={busy}>{t('settings.mcp.protectedPage.actions.reload')}</Button> : null}
      {id && !saved ? <p className={SETTINGS_HELPER_CLASS}>{failure ? '' : t('settings.mcp.protectedPage.loading')}</p> : <>
        {runtimeError ? <div role="alert" className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[color-mix(in_srgb,var(--status-error)_8%,transparent)] p-3">
          <p dir="auto" className="min-w-0 flex-1 basis-60 typography-meta text-foreground wrap-anywhere">{runtimeError}</p>
          <Button variant="outline" size="sm" onClick={() => void reconnect()} disabled={reconnecting || controlsDisabled} aria-busy={reconnecting}><ButtonFeedback state={reconnecting ? 'pending' : null}>{t('settings.providers.page.actions.tryAgain')}</ButtonFeedback></Button>
        </div> : null}
        <ProtectedMcpCredentials state={state} actions={actions} reloadProtected={protectedMcp.reload} autoStart={mode.kind === 'edit' && mode.signIn === true} />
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
            <ProtectedMcpDefinitionFields form={form} setForm={setForm} failure={failure} revision={saved?.revision} missing={missing} />
          </> : <SettingsSection title={t('settings.mcp.page.server.title')} className="first:pt-10" contentClassName="space-y-4">
            <SettingsFieldRow label={t('settings.mcp.protectedPage.enabled')}><Switch checked={form.enabled && !turnOn} aria-label={t('settings.mcp.protectedPage.enabled')} onCheckedChange={switchServer} /></SettingsFieldRow>
            {form.transport === 'stdio' && form.command.kind === 'package' ? <p className={SETTINGS_HELPER_CLASS}>{t(saved?.runtime === 'installing' ? 'settings.mcp.protectedPage.runtime.installing' : saved?.runtime === 'ready' ? 'settings.mcp.protectedPage.runtime.ready' : saved?.runtime === 'failed' ? 'settings.mcp.protectedPage.runtime.failed' : 'settings.mcp.protectedPage.runtime.missing')}</p> : null}
          </SettingsSection>}
          <McpAdvancedSection open={advancedOpen} onOpenChange={setAdvancedOpen}>
            {mode.kind === 'edit' ? <>
              {cards.filter((card) => card.global || card.project).map((card) => <SettingsFieldRow key={card.name} label={t('settings.mcp.protectedPage.usedAs')}>
                <span dir="ltr" className="truncate font-mono typography-meta" title={card.name}>{card.name}</span><SettingsCardChip>{t(PROTECTED_USE_LABEL_KEYS[card.use])}</SettingsCardChip>
                <McpActionsMenu label={t('settings.mcp.grid.actionsAria', { name: card.name })} actions={selectionActions(card, directory).map((action) => ({
                  label: t(action.labelKey), icon: action.icon, destructive: action.destructive,
                  onSelect: () => applySelection(action),
                }))} />
              </SettingsFieldRow>)}
              {typeRow}
              <ProtectedMcpDefinitionFields form={form} setForm={setForm} failure={failure} revision={saved?.revision} missing={missing} />
            </> : null}
            <ProtectedMcpPolicyFields form={form} setForm={setForm} failure={failure} onCommit={autosave.requestSave} disabled={controlsDisabled} control={mode.kind === 'create' ? 'checkbox' : 'switch'} />
            <div className="space-y-2">
              <SettingsCardPill tone={protectionKey === 'protected' ? 'neutral' : 'warning'}><Icon name="lock" className="inline size-3 me-1" />{t(protectionKeys[protectionKey][0])}</SettingsCardPill>
              <p className={SETTINGS_HELPER_CLASS}>{t(protectionKeys[protectionKey][1])}</p>
              {mode.kind === 'edit' && service?.administration === 'shared' ? <p className={SETTINGS_HELPER_CLASS}>{t('settings.mcp.page.scope.sharedAdministration')}</p> : null}
            </div>
          </McpAdvancedSection>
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
