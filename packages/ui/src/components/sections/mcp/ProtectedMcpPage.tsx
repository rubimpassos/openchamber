import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { toast } from '@/components/ui';
import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import { SettingsBackButton, SettingsCardChip, SettingsCardPill } from '@/components/sections/shared/SettingsCards';
import { SettingsSection, SettingsFieldRow, SettingsChipGroup, SettingsCheckboxRow, SETTINGS_HELPER_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { useMcpStore } from '@/stores/useMcpStore';
import { normalizeMcpServerName } from './mcpDraft';
import { McpScopeSelect } from './McpScopeSelect';
import { protectedScopeAvailability } from './protectedMcp';
import { PROTECTED_USE_LABEL_KEYS, protectedCards, selectionActions } from './protectedMcpCards';
import { matchesField, type ProtectedPageProps } from './protectedMcpPageTypes';
import { useProtectedPageState } from './protectedMcpPageState';
import { useProtectedPageActions } from './protectedMcpPageActions';
import { ProtectedMcpCredentials } from './protectedMcpOAuth';
import { ProtectedMcpDefinitionFields } from './protectedMcpDefinitionFields';
import { ProtectedMcpPolicyFields } from './protectedMcpPolicyFields';

/** Only redacted views and selection ids enter shared state. */
export function ProtectedMcpPage(props: ProtectedPageProps) {
  const { mode, directory, protectedMcp } = props;
  const { t } = useI18n();
  const state = useProtectedPageState(mode);
  const actions = useProtectedPageActions(props, state);
  const { id, saved, form, setForm, failure, conflict, busy, confirm, setConfirm, rootRef, recordFailure, load } = state;
  const { autosave, refreshRuntime, missing, controlsDisabled, canSave, destinationDirty, typedSecrets,
    renewals, retypeLabels, leave, save, confirmAction, discard } = actions;
  const runtimeStatus = useMcpStore((store) => store.getStatusForDirectory(directory));
  const runtimeDiagnostics = useMcpStore((store) => store.getDiagnosticForDirectory(directory));
  const availability = protectedScopeAvailability(protectedMcp.state);
  const status = protectedMcp.state.kind === 'ready' ? protectedMcp.state.status : null;
  const service = status?.service.state === 'available' ? status.service.status : null;
  const protectionKey = service?.enforcement.status ?? 'unverified';
  const protectionKeys = {
    protected: ['settings.mcp.protected.enforcement.protected', 'settings.mcp.protected.enforcement.protectedInfo'],
    unverified: ['settings.mcp.protected.enforcement.unverified', 'settings.mcp.protected.enforcement.unverifiedInfo'],
    unprotected: ['settings.mcp.protected.enforcement.unprotected', 'settings.mcp.protected.enforcement.unprotectedInfo'],
  } as const;
  const cards = status && service && id ? protectedCards(status, service.connections).filter((card) => card.connection.id === id && (card.global || card.project)) : [];

  return <SettingsPageLayout title={mode.kind === 'create' ? t('settings.mcp.page.header.newServer') : saved?.name ?? id}
    titleLeading={<SettingsBackButton label={t('settings.mcp.page.back')} onClick={leave} />}
    titleAccessory={<Tooltip><TooltipTrigger asChild><span tabIndex={0}><SettingsCardPill tone={protectionKey === 'protected' ? 'success' : 'warning'}><Icon name="lock" className="inline size-3 me-1" />{t(protectionKeys[protectionKey][0])}</SettingsCardPill></span></TooltipTrigger><TooltipContent side="top" className="max-w-xs">{t(protectionKeys[protectionKey][1])}{service?.administration === 'shared' ? ` ${t('settings.mcp.page.scope.sharedAdministration')}` : ''}</TooltipContent></Tooltip>}
    description={`${t('settings.mcp.page.scope.protected')} · ${t(form.transport === 'stdio' ? 'settings.mcp.page.connection.kindCommand' : 'settings.mcp.page.connection.kindLink')}`}
    onBlurCapture={autosave.onBlurCapture}>
    <div ref={rootRef}>
      {mode.kind === 'edit' && service?.administration === 'shared' ? <p className={`${SETTINGS_HELPER_CLASS} pb-6`}>{t('settings.mcp.page.scope.sharedAdministration')}</p> : null}
      {failure && !failure.field ? <p role="alert" className="typography-meta text-[var(--status-error-text)] pb-4">{failure.message}</p> : null}
      {conflict || (id && !saved && failure) ? <Button variant="outline" size="sm" onClick={() => void load()} disabled={busy}>{t('settings.mcp.protectedPage.actions.reload')}</Button> : null}
      {id && !saved ? <p className={SETTINGS_HELPER_CLASS}>{failure ? '' : t('settings.mcp.protectedPage.loading')}</p> : <>
        <fieldset disabled={controlsDisabled} className="min-w-0">
          <SettingsSection title={t('settings.mcp.page.server.title')} divider={false} contentClassName="space-y-4"
            // Match the ordinary form's Import header height so protection stays under the pointer.
            titleAccessory={mode.kind === 'create' ? <span aria-hidden className="h-6" /> : null}>
            {mode.kind === 'create' ? <div>
              <div data-protected-field="name">
                <SettingsFieldRow label={t('settings.mcp.page.server.name')} controlClassName="flex-wrap @xl:w-auto @xl:flex-1">
                  <Input value={form.name} onChange={(event) => setForm({ ...form, name: normalizeMcpServerName(event.target.value) })}
                    placeholder={t('settings.mcp.page.server.namePlaceholder')} aria-label={t('settings.mcp.page.server.name')}
                    aria-invalid={matchesField(failure, 'name') || undefined} dir="ltr" className="h-7 w-48 min-w-0 max-w-full shrink font-mono px-2" />
                  <McpScopeSelect value={mode.scope} onChange={mode.onScopeChange} projectLocal={mode.projectLocal} directory={directory} protectedCredentials />
                </SettingsFieldRow>
                {matchesField(failure, 'name') ? <p role="alert" className="typography-meta text-[var(--status-error-text)]">{failure?.message}</p> : null}
              </div>
              <SettingsCheckboxRow control={mode.kind === 'create' ? 'checkbox' : 'switch'} checked onChange={() => mode.onUnprotect(form.name, form.transport)} disabled={controlsDisabled} settingsItem="mcp.protect"
                label={t('settings.mcp.page.server.protect')} ariaLabel={t('settings.mcp.page.server.protect')}
                info={t('settings.mcp.page.scope.protectedInfo')}
                description={service?.administration === 'shared' ? t('settings.mcp.page.scope.sharedAdministration') : undefined} />
            </div> : <>
              <SettingsFieldRow label={t('settings.mcp.protectedPage.enabled')}><Switch checked={form.enabled} aria-label={t('settings.mcp.protectedPage.enabled')} onCheckedChange={(enabled) => { setForm({ ...form, enabled }); autosave.requestSave(); }} /></SettingsFieldRow>
              {cards.map((card) => {
                const liveStatus = runtimeStatus[card.name]?.status.status ?? runtimeDiagnostics[card.name]?.status;
                return <SettingsFieldRow key={card.name} label={t('settings.mcp.protectedPage.usedAs')}>
                  <span dir="ltr" className="truncate font-mono typography-meta" title={card.name}>{card.name}</span><SettingsCardChip>{t(PROTECTED_USE_LABEL_KEYS[card.use])}</SettingsCardChip>
                  {status?.selections?.effective[card.name]?.connection === id && liveStatus ? <SettingsCardPill tone={liveStatus === 'connected' ? 'success' : liveStatus === 'failed' ? 'error' : 'neutral'}>{t(liveStatus === 'connected' ? 'settings.mcp.page.status.label.connected' : liveStatus === 'failed' ? 'settings.mcp.page.status.label.failed' : liveStatus === 'needs_auth' ? 'settings.mcp.page.status.label.needsAuth' : 'settings.mcp.grid.status.pending')}</SettingsCardPill> : null}
                  <DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" size="sm" aria-label={t('settings.mcp.grid.actionsAria', { name: card.name })}><Icon name="more-2" className="size-4" /></Button></DropdownMenuTrigger><DropdownMenuContent align="end">
                    {selectionActions(card, directory).map((action) => <DropdownMenuItem key={action.id} variant={action.destructive ? 'destructive' : 'default'} onClick={() => { void protectedMcp.change(action.name, action.request).then(refreshRuntime).catch((error) => { if (!(error instanceof Error)) throw error; toast.error(recordFailure(error)); }); }}><Icon name={action.icon} className="size-4" />{t(action.labelKey)}</DropdownMenuItem>)}
                  </DropdownMenuContent></DropdownMenu>
                </SettingsFieldRow>;
              })}
              {form.transport === 'stdio' && form.command.kind === 'package' ? <p className={SETTINGS_HELPER_CLASS}>{t(saved?.runtime === 'installing' ? 'settings.mcp.protectedPage.runtime.installing' : saved?.runtime === 'ready' ? 'settings.mcp.protectedPage.runtime.ready' : saved?.runtime === 'failed' ? 'settings.mcp.protectedPage.runtime.failed' : 'settings.mcp.protectedPage.runtime.missing')}</p> : null}
            </>}
            <SettingsFieldRow label={t('settings.mcp.protectedPage.type')}><SettingsChipGroup value={form.transport} onChange={(transport) => setForm({ ...form, transport })} options={[
              { value: 'stdio', label: t('settings.mcp.page.connection.kindCommand') }, { value: 'http', label: t('settings.mcp.page.connection.kindLink') },
            ]} /></SettingsFieldRow>
          </SettingsSection>
          <ProtectedMcpDefinitionFields form={form} setForm={setForm} failure={failure} revision={saved?.revision} missing={missing} />
          <ProtectedMcpPolicyFields form={form} setForm={setForm} failure={failure} onCommit={autosave.requestSave} disabled={controlsDisabled} control={mode.kind === 'create' ? 'checkbox' : 'switch'} />
        </fieldset>
        <ProtectedMcpCredentials state={state} actions={actions} reloadProtected={protectedMcp.reload} />
        {saved && (destinationDirty || typedSecrets) ? <div className="space-y-3 pb-6" data-protected-save>
          <p className={SETTINGS_HELPER_CLASS}>{t(destinationDirty ? 'settings.mcp.protectedPage.save.destination' : 'settings.mcp.protectedPage.save.credentials')}</p>
          {renewals.length ? <p className="typography-meta text-[var(--status-warning-text)]">{t('settings.mcp.protectedPage.save.retype', { labels: retypeLabels })}</p> : null}
          {destinationDirty && (form.oauth.enabled || form.awsSso) ? <p className={SETTINGS_HELPER_CLASS}>{t('settings.mcp.protectedPage.save.signInAgain')}</p> : null}
          <div className="flex items-center gap-2"><Button size="sm" onClick={() => void save()} disabled={!canSave}>{t('settings.mcp.protectedPage.actions.save')}</Button><Button variant="ghost" size="sm" disabled={busy} onClick={() => void discard()}>{t('settings.mcp.protectedPage.actions.discard')}</Button></div>
        </div> : null}
        <div className="flex items-center gap-2 pb-8">
          {mode.kind === 'create' ? <><Button size="sm" onClick={() => void save()} disabled={!canSave || !availability.visible || availability.disabledReason !== null}>{t(busy ? 'settings.common.actions.saving' : 'settings.common.actions.create')}</Button><Button variant="ghost" size="sm" onClick={leave} disabled={busy}>{t('settings.common.actions.cancel')}</Button></>
            : <Button variant="destructive" size="sm" onClick={() => setConfirm('delete')} disabled={controlsDisabled || conflict}>{t('settings.mcp.protectedPage.actions.delete')}</Button>}
        </div>
      </>}
    </div>
    <Dialog open={confirm !== null} onOpenChange={(open) => { if (!open && !busy) setConfirm(null); }}><DialogContent className="max-w-md"><DialogHeader>
      <DialogTitle>{t(confirm === 'delete' ? 'settings.mcp.protected.delete.title' : 'settings.mcp.protectedPage.forget.title', { name: saved?.name ?? '' })}</DialogTitle>
      <DialogDescription>{t(confirm === 'delete' ? 'settings.mcp.protected.delete.description' : 'settings.mcp.protectedPage.forget.description')}</DialogDescription>
    </DialogHeader><DialogFooter><Button variant="outline" disabled={busy} onClick={() => setConfirm(null)}>{t('settings.common.actions.cancel')}</Button><Button variant="destructive" disabled={busy} onClick={() => void confirmAction()}>{t(confirm === 'delete' ? 'settings.common.actions.delete' : 'settings.mcp.protectedPage.actions.forget')}</Button></DialogFooter></DialogContent></Dialog>
  </SettingsPageLayout>;
}
