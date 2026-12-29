import React from 'react';
import { SettingsProjectSelector } from '@/components/sections/shared/SettingsProjectSelector';
import { useShallow } from 'zustand/react/shallow';
import { Button, ButtonFeedback } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from '@/components/ui';
import { Icon } from '@/components/icon/Icon';
import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import { SettingsCardToolbar, type SettingsCardAction } from '@/components/sections/shared/SettingsCards';
import { SETTINGS_HELPER_CLASS } from '@/components/sections/shared/SettingsSection';
import { useSettingsDirectory } from '@/hooks/useSettingsDirectory';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { rankByQuery } from '@/lib/search/fuzzySearch';
import { cn } from '@/lib/utils';
import { hasLoadedMcpConfigsForDirectory, selectMcpServersForDirectory, useMcpConfigStore, type McpDraft } from '@/stores/useMcpConfigStore';
import { useMcpStore } from '@/stores/useMcpStore';
import { useOpenIntegrationsCatalog } from '@/components/sections/integrations/useOpenIntegrationsCatalog';
import { useIntegrationPolicyBlock } from '@/components/sections/shared/useIntegrationPolicyBlock';
import { emptyMcpDraft } from './mcpDraft';
import { McpAppsCheckbox } from './McpAppsCheckbox';
import { McpSwitchRuntimeOnlyCheckbox } from './McpSwitchRuntimeOnlyCheckbox';
import { MCP_SCOPE_LABEL_KEYS } from './mcpScope';
import { McpDisclosure } from './McpAdvancedSection';
import { McpServerRow } from './McpServerRow';
import { configuredServerState, describeMcpServer, MCP_STATE_LABELS, mcpServerHost, protectedServerState, type McpServerState } from './mcpServerState';
import { deleteProtectedConnection, setProtectedConnectionEnabled, PROTECTED_SERVICE_PROBLEM_KEYS, ProtectedMcpRequestError, type useProtectedMcp, type ProtectedConnection, type ProtectedSelectionRequest } from './protectedMcp';
import { hasProtectedSelections, orphanActions, orphanedSelections, PROTECTED_USE_LABEL_KEYS, protectedCards, selectionActions, turnOnAction } from './protectedMcpCards';

const FINDING_KEYS = new Map<string, I18nKey>([
  ['engine_is_root', 'settings.mcp.protected.finding.engine_is_root'],
  ['owned_by_engine', 'settings.mcp.protected.finding.owned_by_engine'],
  ['untrusted_owner', 'settings.mcp.protected.finding.untrusted_owner'],
  ['writable_by_others', 'settings.mcp.protected.finding.writable_by_others'],
  ['writable_by_group', 'settings.mcp.protected.finding.writable_by_group'],
  ['acl_writable_by_engine', 'settings.mcp.protected.finding.acl_writable_by_engine'],
  ['acl_unreadable', 'settings.mcp.protected.finding.acl_unreadable'],
  ['acl_not_inspected', 'settings.mcp.protected.finding.acl_not_inspected'],
  ['path_missing', 'settings.mcp.protected.finding.path_missing'],
  ['private_directory_open', 'settings.mcp.protected.finding.private_directory_open'],
  ['socket_not_inspected', 'settings.mcp.protected.finding.socket_not_inspected'],
  ['root_equivalent_socket', 'settings.mcp.protected.finding.root_equivalent_socket'],
  ['root_equivalent_group', 'settings.mcp.protected.finding.root_equivalent_group'],
  ['engine_can_escalate', 'settings.mcp.protected.finding.engine_can_escalate'],
  ['engine_account_can_administer', 'settings.mcp.protected.finding.engine_account_can_administer'],
  ['container_group_member', 'settings.mcp.protected.finding.container_group_member'],
  ['groups_unreadable', 'settings.mcp.protected.finding.groups_unreadable'],
  ['engine_unit_unreadable', 'settings.mcp.protected.finding.engine_unit_unreadable'],
  ['not_checked', 'settings.mcp.protected.finding.not_checked'],
  ['preflight_failed', 'settings.mcp.protected.finding.preflight_failed'],
]);

const ProtectedServiceNotice: React.FC<Pick<ReturnType<typeof useProtectedMcp>, 'state' | 'reload'>> = ({ state, reload }) => {
  const { t } = useI18n();
  const [findingsOpen, setFindingsOpen] = React.useState(false);
  if (state.kind === 'loading' || state.kind === 'unsupported') return null;
  if (state.kind === 'failed') return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
      <p role="status" className={SETTINGS_HELPER_CLASS}>{t('settings.mcp.protected.loadFailed')}</p>
      <Button variant="outline" size="sm" onClick={() => void reload()}>{t('settings.providers.page.actions.tryAgain')}</Button>
    </div>
  );
  const { status } = state;
  const { service } = status;
  if (!status.host.supported || service.state === 'unsupported_platform') return null;
  if (service.state === 'not_installed' && !hasProtectedSelections(status) && !status.selectionsError) return null;
  const enforcement = service.state === 'available' ? service.status.enforcement : null;
  if (service.state === 'available' && enforcement?.status === 'protected' && !status.selectionsError) return null;
  return (
    <div role="status" className={cn(SETTINGS_HELPER_CLASS, 'mb-4 space-y-2')}>
      {service.state !== 'available' && (service.state !== 'not_installed' || hasProtectedSelections(status)) ? <p>{t(PROTECTED_SERVICE_PROBLEM_KEYS[service.state])}</p> : null}
      {status.selectionsError ? <p>{t('settings.mcp.protected.selectionsUnreadable')}</p> : null}
      {enforcement && enforcement.status !== 'protected' ? (
        <McpDisclosure open={findingsOpen} onOpenChange={setFindingsOpen} contentClassName="ps-5 pt-1"
          title={<span className={SETTINGS_HELPER_CLASS}>{t(enforcement.status === 'unverified' ? 'settings.mcp.protected.notice.unverifiedLead' : 'settings.mcp.protected.notice.unprotectedLead')}</span>}>
          <ul className="space-y-1">
            {enforcement.findings.map((finding, index) => {
              const key = FINDING_KEYS.get(finding.code) ?? 'settings.mcp.protected.finding.other';
              // Keep the complete translated sentence while styling only its subject.
              const [before, after] = t(key, { code: finding.code }).split('{subject}');
              return <li key={`${finding.code}:${finding.subject ?? ''}:${index}`} className="break-words">{before}{after !== undefined ? <><code dir="ltr" className="font-mono break-all">{finding.subject}</code>{after}</> : null}</li>;
            })}
          </ul>
        </McpDisclosure>
      ) : null}
    </div>
  );
};

const nextServerName = (existing: readonly { name: string }[]): string => {
  const baseName = 'new-mcp-server';
  let name = baseName;
  let counter = 1;
  while (existing.some((server) => server.name === name)) {
    name = `${baseName}-${counter}`;
    counter += 1;
  }
  return name;
};

type McpGridProps = {
  readonly protectedMcp: ReturnType<typeof useProtectedMcp>;
  readonly onSignIn: (target: { readonly server: string } | { readonly connection: string }) => void;
};

export const McpGrid: React.FC<McpGridProps> = ({ protectedMcp, onSignIn }) => {
  const { t } = useI18n();
  const settingsDirectory = useSettingsDirectory();
  const openCatalog = useOpenIntegrationsCatalog();
  const { setSelectedMcp, setSelectedProtected, setMcpDraft, loadMcpConfigs, updateMcp, deleteMcp } = useMcpConfigStore(useShallow((state) => ({
    setSelectedMcp: state.setSelectedMcp,
    setSelectedProtected: state.setSelectedProtected,
    setMcpDraft: state.setMcpDraft,
    loadMcpConfigs: state.loadMcpConfigs,
    updateMcp: state.updateMcp,
    deleteMcp: state.deleteMcp,
  })));
  const [deleteTarget, setDeleteTarget] = React.useState<Pick<McpDraft, 'name' | 'scope'> | null>(null);
  const [isDeleting, setIsDeleting] = React.useState(false);
  const servers = useMcpConfigStore((state) => selectMcpServersForDirectory(state, settingsDirectory));
  const mcpStatus = useMcpStore((state) => state.getStatusForDirectory(settingsDirectory));
  const configsLoaded = useMcpConfigStore((state) => hasLoadedMcpConfigsForDirectory(state, settingsDirectory));
  const isBlocked = useIntegrationPolicyBlock(settingsDirectory);
  const refreshStatus = useMcpStore((state) => state.refresh);
  const connectMcp = useMcpStore((state) => state.connect);
  const getErrorForDirectory = useMcpStore((state) => state.getErrorForDirectory);
  const [isRefreshing, setIsRefreshing] = React.useState(false);
  const [configFailed, setConfigFailed] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const { state: protectedState, change: changeProtected, reload: reloadProtected } = protectedMcp;
  const [busySelection, setBusySelection] = React.useState<string | null>(null);
  const [busyServer, setBusyServer] = React.useState<string | null>(null);
  const [protectedDeleteTarget, setProtectedDeleteTarget] = React.useState<ProtectedConnection | null>(null);
  const [isDeletingProtected, setIsDeletingProtected] = React.useState(false);

  React.useEffect(() => {
    let current = true;
    void loadMcpConfigs({ directory: settingsDirectory }).then((ok) => { if (current) setConfigFailed(!ok); });
    return () => { current = false; };
  }, [loadMcpConfigs, settingsDirectory]);

  const handleRefresh = () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    const minSpin = new Promise((resolve) => setTimeout(resolve, 500));
    void Promise.all([refreshStatus({ directory: settingsDirectory, silent: true }), reloadProtected(), minSpin])
      .then(() => {
        const error = getErrorForDirectory(settingsDirectory);
        if (error) toast.error(error);
      })
      .finally(() => setIsRefreshing(false));
  };

  const handleCreate = () => {
    const name = nextServerName(servers);
    setMcpDraft(emptyMcpDraft(name));
    setSelectedMcp(name);
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const { name, scope } = deleteTarget;
    setIsDeleting(true);
    const result = await deleteMcp(name, settingsDirectory, scope);
    if (result.ok) {
      if (result.reloadFailed) {
        toast.warning(result.message || t('settings.mcp.page.toast.serverDeletedReloadFailed', { name }), {
          description: result.warning || t('settings.mcp.page.toast.refreshListIfStale'),
        });
      } else {
        toast.success(result.message || t('settings.mcp.page.toast.serverDeleted', { name }));
      }
      setDeleteTarget(null);
    } else {
      toast.error(t('settings.mcp.page.toast.deleteFailed'));
    }
    setIsDeleting(false);
  };

  const runOnServer = async (name: string, action: () => Promise<void>, failedKey: I18nKey) => {
    setBusyServer(name);
    try {
      await action();
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      toast.error(error.message || t(failedKey));
    } finally {
      setBusyServer(null);
    }
  };
  const setServerEnabled = (name: string, enabled: boolean) => runOnServer(name, async () => {
    const result = await updateMcp(name, { disabled: !enabled }, settingsDirectory);
    if (!result.ok) throw new Error(t('settings.mcp.page.toast.saveFailed'));
    await refreshStatus({ directory: settingsDirectory, silent: true });
  }, 'settings.mcp.page.toast.saveFailed');
  const reconnectServer = (name: string) => runOnServer(name, async () => {
    await connectMcp(name, settingsDirectory);
    const next = useMcpStore.getState().getStatusForDirectory(settingsDirectory)[name]?.status;
    if (next?.status === 'failed') throw new Error(next.error);
  }, 'settings.mcp.page.toast.connectionFailed');
  const enableConnection = (name: string, connection: ProtectedConnection) => runOnServer(name, async () => {
    try {
      await setProtectedConnectionEnabled(connection.id, { expectedRevision: connection.revision, enabled: true });
      await connectMcp(name, settingsDirectory).catch(() => undefined);
    } finally {
      await reloadProtected();
    }
  }, 'settings.mcp.protected.saveFailed');

  const applySelection = async (name: string, request: ProtectedSelectionRequest) => {
    setBusySelection(name);
    try {
      await changeProtected(name, request);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      toast.error(error instanceof ProtectedMcpRequestError && error.code === 'name_in_use'
        ? t('settings.mcp.protected.nameInUse', { name })
        : t('settings.mcp.protected.saveFailed'));
    } finally {
      setBusySelection(null);
    }
  };
  const toRowActions = (actions: ReturnType<typeof selectionActions>): SettingsCardAction[] => actions.map((action) => ({
    label: t(action.labelKey), icon: action.icon, destructive: action.destructive,
    onSelect: () => void applySelection(action.name, action.request),
  }));
  const handleProtectedDelete = async () => {
    if (!protectedDeleteTarget || isDeletingProtected) return;
    const { id, name, revision } = protectedDeleteTarget;
    setIsDeletingProtected(true);
    try {
      const notUpdated = await deleteProtectedConnection(id, { expectedRevision: revision });
      setProtectedDeleteTarget(null);
      if (notUpdated.length > 0) toast.warning(t('settings.mcp.protected.delete.selectionsNotUpdated'));
      else toast.success(t('settings.mcp.page.toast.serverDeleted', { name }));
      await reloadProtected();
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      setProtectedDeleteTarget(null);
      toast.error(t('settings.mcp.page.toast.deleteFailed'));
      await reloadProtected();
    } finally {
      setIsDeletingProtected(false);
    }
  };

  const protectedStatus = protectedState.kind === 'ready' && protectedState.status.host.supported && protectedState.status.service.state !== 'unsupported_platform'
    ? protectedState.status : null;
  const connections = protectedStatus?.service.state === 'available' ? protectedStatus.service.status.connections : [];
  const cards = protectedStatus ? protectedCards(protectedStatus, connections) : [];
  const orphans = protectedStatus ? orphanedSelections(protectedStatus, connections) : [];

  // external: #5935 Console MCP servers have no editable config entry. Wait for
  // protected discovery so aliases and orphan selections keep their own cards.
  const representedNames = new Set([...servers, ...cards, ...orphans].map((server) => server.name));
  const runtimeServers = (configsLoaded || configFailed) && protectedState.kind !== 'loading'
    ? Object.values(mcpStatus).filter((server) => !representedNames.has(server.name))
    : [];
  const rows = [
    ...servers.map((server) => ({ kind: 'config' as const, server })),
    ...runtimeServers.map((server) => ({ kind: 'runtime' as const, server })),
  ];
  const filtered = rankByQuery(rows, query, (row) => [
    row.server.name,
    ...(row.kind === 'config'
      ? row.server.type === 'local' ? [row.server.command?.join(' ') ?? ''] : [row.server.url ?? '', describeMcpServer(row.server.name, row.server.url).title]
      : []),
  ]);
  const hasQuery = query.trim().length > 0;
  const filteredProtected = rankByQuery(cards, query, ({ name, connection }) => [name, connection.name, connection.target.label, describeMcpServer(name, connection.target.label).title]);
  const filteredOrphans = rankByQuery(orphans, query, ({ name }) => [name]);
  const rowCount = rows.length + cards.length + orphans.length;
  const matchCount = filtered.length + filteredProtected.length + filteredOrphans.length;

  const waitsForPerson = (state: McpServerState): boolean => state === 'needs_sign_in' || state === 'needs_credential';
  const statusLabel = (state: McpServerState) =>
    state === 'unknown' || waitsForPerson(state) ? null : { label: t(MCP_STATE_LABELS[state].key), tone: MCP_STATE_LABELS[state].tone };
  const subtitleOf = (state: McpServerState, what: string, error: string | null): string =>
    state !== 'unknown' && waitsForPerson(state) ? t(MCP_STATE_LABELS[state].key) : error?.trim() || what;
  const nextStep = (state: McpServerState, on: {
    readonly signIn: () => void; readonly retry: () => void; readonly turnOn?: () => void; readonly configure?: () => void;
  }): React.ComponentProps<typeof McpServerRow>['step'] => {
    switch (state) {
      case 'needs_sign_in': return { label: t('settings.mcp.page.actions.signIn'), primary: true, onSelect: on.signIn };
      case 'needs_credential': return on.configure ? { label: t('integrationsCatalog.action.configure'), primary: true, onSelect: on.configure } : null;
      case 'failed': return { label: t('settings.providers.page.actions.tryAgain'), onSelect: on.retry };
      case 'off':
      case 'off_here': return on.turnOn ? { label: t('settings.mcp.list.turnOn'), onSelect: on.turnOn } : null;
      default: return null;
    }
  };

  return (
    <SettingsPageLayout
      title={t('settings.page.mcp.title')}
      namedBySidebar
    >
      <SettingsCardToolbar
        search={rowCount > 0 ? { value: query, onChange: setQuery, placeholder: t('settings.mcp.grid.searchPlaceholder') } : null}
        actions={(
          <>
            <Button
              variant="ghost"
              size="icon"
              className="size-7 shrink-0"
              disabled={isRefreshing}
              onClick={handleRefresh}
              aria-label={t('settings.mcp.sidebar.actions.refreshStatusAria')}
              title={t('settings.mcp.sidebar.actions.refreshStatusTitle')}
            >
              <Icon name="refresh" className={cn('size-4', isRefreshing && 'animate-spin')} />
            </Button>
            <SettingsProjectSelector className="min-w-0 w-56" />
          </>
        )}
      />

      <ProtectedServiceNotice state={protectedState} reload={reloadProtected} />

      {configFailed ? <p role="status">{t('common.unavailable')}</p> : rowCount === 0 ? (
        <p className="py-6 typography-meta text-muted-foreground">{t('settings.mcp.grid.empty')}</p>
      ) : matchCount === 0 ? (
        <p className="py-6 typography-meta text-muted-foreground">{t('settings.mcp.grid.noMatches', { query: query.trim() })}</p>
      ) : null}

      <ul className="divide-y divide-[var(--surface-subtle)]">
        {filtered.map((row) => {
          const { name } = row.server;
          const runtime = row.kind === 'runtime' ? row.server.status : mcpStatus[name]?.status;
          if (row.kind === 'runtime') {
            const state = configuredServerState({ enabled: true, blocked: isBlocked(`mcp:${name}`), status: runtime?.status });
            return <McpServerRow key={name} name={name} title={name} subtitle={t('settings.mcp.grid.runtimeProvided')} status={statusLabel(state)} />;
          }
          const { server } = row;
          const enabled = server.disabled !== true;
          const state = configuredServerState({ enabled, blocked: isBlocked(`mcp:${name}`), status: runtime?.status });
          const url = server.type === 'remote' ? server.url ?? '' : undefined;
          const { title, account } = describeMcpServer(name, url);
          const what = account ? t(account.key, account.inputs)
            : url === undefined ? t('settings.mcp.list.localCommand') : mcpServerHost(url);
          const error = runtime?.status === 'failed' ? runtime.error : null;
          return (
            <McpServerRow
              key={name}
              name={name}
              title={title}
              subtitle={subtitleOf(state, server.scope && server.scope !== 'user' ? `${what} · ${t(MCP_SCOPE_LABEL_KEYS[server.scope])}` : what, error)}
              status={statusLabel(state)}
              step={nextStep(state, {
                signIn: () => onSignIn({ server: name }),
                turnOn: () => void (enabled ? reconnectServer(name) : setServerEnabled(name, true)),
                retry: () => void reconnectServer(name),
              })}
              busy={busyServer === name}
              onOpen={() => { setMcpDraft(null); setSelectedMcp(name); }}
              actions={[
                ...(state !== 'off' && state !== 'blocked' ? [{ label: t('settings.mcp.list.turnOff'), icon: 'close-circle' as const, onSelect: () => void setServerEnabled(name, false) }] : []),
                {
                  label: t('settings.common.actions.delete'), icon: 'delete-bin', destructive: true,
                  onSelect: () => setDeleteTarget({ name, scope: server.scope ?? 'user' }),
                },
              ]}
            />
          );
        })}
        {filteredProtected.map((card) => {
          const { connection, name, use } = card;
          const selection = protectedStatus?.selections?.effective[name];
          const effective = selection?.connection === connection.id && !selection.disabled;
          const runtime = mcpStatus[name]?.status;
          const state = protectedServerState(card, { effective, blocked: isBlocked(`mcp:${name}`), status: runtime?.status });
          const busy = busyServer === name || busySelection === name || (isDeletingProtected && protectedDeleteTarget?.id === connection.id);
          const { title, account } = describeMcpServer(name, connection.target.kind === 'url' ? connection.target.label : undefined);
          const what = account ? t(account.key, account.inputs)
            : connection.target.kind === 'url' ? mcpServerHost(connection.target.label) : t('settings.mcp.list.localCommand');
          const details = [name === connection.name ? null : connection.name, what, use === 'project' ? t(PROTECTED_USE_LABEL_KEYS.project) : null];
          const open = () => { setMcpDraft(null); setSelectedProtected(connection.id); };
          const turnOn = connection.enabled ? turnOnAction(card, protectedStatus) : null;
          const error = effective && runtime?.status === 'failed' ? runtime.error : null;
          return (
            <McpServerRow
              key={`${connection.id}:${name}`}
              name={name}
              title={title}
              locked
              subtitle={subtitleOf(state, details.filter(Boolean).join(' · '), error)}
              status={statusLabel(state)}
              step={nextStep(state, {
                signIn: () => onSignIn({ connection: connection.id }),
                configure: open,
                turnOn: !connection.enabled ? () => void enableConnection(name, connection)
                  : turnOn ? () => void applySelection(turnOn.name, turnOn.request) : undefined,
                retry: () => void reconnectServer(name),
              })}
              busy={busy}
              onOpen={open}
              actions={busySelection !== null || isDeletingProtected ? [] : [
                ...toRowActions(selectionActions(card, settingsDirectory).filter((action) => action.id !== turnOn?.id)), {
                  label: t('settings.mcp.protected.action.delete'), icon: 'delete-bin', destructive: true,
                  onSelect: () => setProtectedDeleteTarget(connection),
                },
              ]}
            />
          );
        })}
        {filteredOrphans.map((orphan) => (
          <McpServerRow
            key={`missing-${orphan.name}`}
            name={orphan.name}
            title={orphan.name}
            subtitle={t(PROTECTED_USE_LABEL_KEYS[orphan.use])}
            status={{ label: t('settings.mcp.protected.unavailable'), tone: 'error' }}
            busy={busySelection === orphan.name}
            actions={busySelection !== null || isDeletingProtected ? [] : toRowActions(orphanActions(orphan))}
          />
        ))}
        {hasQuery || configFailed ? null : (
          <li className="flex flex-wrap items-center gap-2 py-3">
            <Button variant="outline" size="sm" data-settings-item="mcp.create" onClick={openCatalog ?? handleCreate}>
              <Icon name="add" className="size-3.5" />
              {t('settings.mcp.list.add')}
            </Button>
            {openCatalog ? (
              <Button variant="ghost" size="sm" title={t('settings.mcp.grid.addHint')} onClick={handleCreate}>
                {t('settings.mcp.list.otherServer')}
              </Button>
            ) : null}
          </li>
        )}
      </ul>

      <div className="mt-6">
        <McpSwitchRuntimeOnlyCheckbox />
        <McpAppsCheckbox />
      </div>
      <Dialog open={protectedDeleteTarget !== null} onOpenChange={(open) => { if (!open && !isDeletingProtected) setProtectedDeleteTarget(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('settings.mcp.protected.delete.title', { name: protectedDeleteTarget?.name ?? '' })}</DialogTitle>
            <DialogDescription>{t('settings.mcp.protected.delete.description')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" size="sm" disabled={isDeletingProtected} onClick={() => setProtectedDeleteTarget(null)}>{t('settings.common.actions.cancel')}</Button>
            <Button variant="destructive" size="sm" disabled={isDeletingProtected} onClick={() => void handleProtectedDelete()}>{t('settings.common.actions.delete')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteTarget !== null} onOpenChange={(open) => { if (!open && !isDeleting) setDeleteTarget(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('settings.mcp.page.deleteDialog.title', { name: deleteTarget?.name ?? '' })}</DialogTitle>
            <DialogDescription>
              {deleteTarget?.scope === 'local' ? t('settings.mcp.page.deleteDialog.localDescription') : <>
                {t('settings.mcp.page.deleteDialog.descriptionPrefix')}{' '}
                <code className="text-foreground">opencode.json</code>.
                {' '}
                {t('settings.mcp.page.deleteDialog.descriptionSuffix')}
              </>}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleteTarget(null)} disabled={isDeleting}>
              {t('settings.common.actions.cancel')}
            </Button>
            <Button variant="destructive-confirm" onClick={() => void handleDelete()} disabled={isDeleting} aria-busy={isDeleting}>
              <ButtonFeedback state={isDeleting ? 'pending' : null}>{t('settings.common.actions.delete')}</ButtonFeedback>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SettingsPageLayout>
  );
};
