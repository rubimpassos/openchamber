import { rankByQuery } from '@/lib/search/fuzzySearch';
import React from 'react';
import { toast } from '@/components/ui';
import { Button, ButtonFeedback } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Input } from '@/components/ui/input';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { MCP_STATE_LABELS } from '@/components/sections/mcp/mcpServerState';
import { createProtectedConnection, deleteProtectedConnection, useProtectedMcp } from '@/components/sections/mcp/protectedMcp';
import { useDescribeProtectedError } from '@/components/sections/mcp/protectedMcpSignIn';
import { GLOBAL_TARGET } from '@/components/sections/shared/projectTarget';
import { useIntegrationPolicyBlock } from '@/components/sections/shared/useIntegrationPolicyBlock';
import { cn } from '@/lib/utils';
import { CatalogRowAction, CatalogStatus, type CatalogCardStatus, type CatalogOperation } from './integrationsCatalog/CatalogRowAction';
import { CatalogConfirm, type ConfirmRequest } from './integrationsCatalog/CatalogConfirm';
import { CatalogSetup } from './integrationsCatalog/CatalogSetup';
import { CatalogAccount } from './integrationsCatalog/CatalogAccount';
import { accountUrl, installedMcpKey, installedMcpState, installedMcpUrl } from './integrationsCatalog/installedMcp';
import { useCatalogAccounts } from './integrationsCatalog/useCatalogAccounts';
import { buildCatalogMcpDraft, buildCatalogProtectedDefinition, copyMcpDraft } from './integrationsCatalog/catalogMcp';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { selectSettingsTarget } from '@/lib/settings/machine-target';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useMcpConfigStore } from '@/stores/useMcpConfigStore';
import { useMcpStore } from '@/stores/useMcpStore';
import type { McpServerStatus } from '@/lib/opencode/model';
import { usePluginsStore, type PluginEntry, type RegistryResult } from '@/stores/usePluginsStore';
import { useSkillsStore, type DiscoveredSkill } from '@/stores/useSkillsStore';
import { openSkillSettings } from '@/components/sections/skills/openSkillSettings';
import { useSkillsCatalogStore } from '@/stores/useSkillsCatalogStore';
import { useGuestsStore } from '@/lib/guests/store';
import { installGuest, uninstallGuest } from '@/lib/guests/install';
import { loadGuestCatalog } from '@/lib/guests/load-catalog';
import { useUIStore } from '@/stores/useUIStore';
import { brandIconFor } from '@/lib/integrations-catalog/brand-icons';
import { vendorLogoFor } from '@/lib/integrations-catalog/vendor-logos';
import {
  CATALOG_CATEGORY_ORDER,
  CATALOG_ENTRIES,
  CATALOG_FEATURED_IDS,
  getCatalogEntry,
  catalogComponentName,
  catalogMcpComponent,
  catalogPluginPackageName,
  type CatalogCategory,
  type CatalogComponent,
  type CatalogEntry,
  type CatalogMcpComponent,
  type CatalogPluginComponent,
  type CatalogSkillComponent,
} from '@/lib/integrations-catalog/registry';
import { catalogEntryHasAllInputs, interpolateCatalogTokens } from '@/lib/integrations-catalog/inputs';

const catalogComponentKey = (component: CatalogComponent): string => {
  if (component.kind === 'skill') return `skill:${component.subpath}`;
  if (component.kind === 'plugin') return `plugin:${component.spec}`;
  if (component.kind === 'extension') return `extension:${component.guestId}`;
  return 'mcp';
};

const catalogComponentHref = (component: CatalogComponent): string | null => {
  if (component.kind === 'skill') return `https://github.com/${component.source}/tree/HEAD/${component.subpath}`;
  if (component.kind === 'plugin') return `https://www.npmjs.com/package/${catalogPluginPackageName(component.spec)}`;
  if (component.kind === 'extension') return component.gitUrl;
  return null;
};

const EMPTY_MCP_STATUSES: Record<string, McpServerStatus> = {};
const EMPTY_PLUGIN_ENTRIES: PluginEntry[] = [];
const EMPTY_GUESTS: import('@/lib/guests/types').InstalledGuest[] = [];
const EMPTY_REGISTRY_INFO: Record<string, RegistryResult> = {};
const EMPTY_SKILLS: DiscoveredSkill[] = [];

const skillReportedName = (component: CatalogSkillComponent): string => component.skillName ?? component.skillDir;

const CATEGORY_LABEL_KEY = {
  product: 'integrationsCatalog.category.product',
  openchamber: 'integrationsCatalog.category.openchamber',
  code: 'integrationsCatalog.category.code',
  design: 'integrationsCatalog.category.design',
  cloud: 'integrationsCatalog.category.cloud',
  data: 'integrationsCatalog.category.data',
  quality: 'integrationsCatalog.category.quality',
  ai: 'integrationsCatalog.category.ai',
  other: 'integrationsCatalog.category.other',
} satisfies Record<CatalogCategory, I18nKey>;

const TILE_SIZE = {
  sm: { tile: 'size-5 rounded-[calc(5px*var(--oc-corners,1))]', glyph: 'size-3' },
  md: { tile: 'size-10 rounded-[var(--oc-radius-tile)]', glyph: 'size-[22px]' },
  lg: { tile: 'size-16 rounded-[var(--oc-radius-window)]', glyph: 'size-9' },
} as const;

function BrandTile({ entry, size }: { entry: CatalogEntry; size: keyof typeof TILE_SIZE }): React.ReactNode {
  const brand = brandIconFor(entry.id);
  const logo = brand ? undefined : vendorLogoFor(entry.id);
  const { tile, glyph } = TILE_SIZE[size];
  if (logo) {
    return <img src={logo} alt="" draggable={false} className={cn(tile, 'shrink-0 object-cover ring-1 ring-[var(--interactive-border)]')} />;
  }
  return (
    <div
      className={cn(tile, 'flex shrink-0 items-center justify-center ring-1 ring-inset ring-[var(--interactive-border)]', brand ? null : 'bg-[var(--surface-muted)] text-muted-foreground')}
      style={brand ? { backgroundColor: brand.color, color: brand.glyph } : undefined}
    >
      {brand ? (
        <svg viewBox="0 0 24 24" className={glyph} aria-hidden="true">
          <path d={brand.path} fill="currentColor" />
        </svg>
      ) : (
        <Icon name={entry.icon} className={glyph} />
      )}
    </div>
  );
}

function SectionHeading({ title, count }: { title: string; count?: number }): React.ReactNode {
  return (
    <h2 className="flex items-baseline gap-2 border-b border-[var(--interactive-border)] pb-2.5 text-base font-medium text-foreground">
      {title}
      {count !== undefined ? <span className="text-sm font-normal text-muted-foreground">{count}</span> : null}
    </h2>
  );
}

const COMPONENT_ICON = {
  mcp: 'server',
  plugin: 'puzzle',
  skill: 'box-3',
  extension: 'apps',
} satisfies Record<CatalogComponent['kind'], IconName>;

export function IntegrationsCatalogView(): React.ReactNode {
  const { t } = useI18n();
  const open = useUIStore((state) => state.isIntegrationsCatalogOpen);
  const setSettingsDialogOpen = useUIStore((state) => state.setSettingsDialogOpen);
  const setSettingsPage = useUIStore((state) => state.setSettingsPage);
  const currentDirectory = useDirectoryStore((state) => state.currentDirectory);

  const loadMcpConfigs = useMcpConfigStore((state) => state.loadMcpConfigs);
  const createMcp = useMcpConfigStore((state) => state.createMcp);
  const deleteMcp = useMcpConfigStore((state) => state.deleteMcp);
  const setSelectedMcp = useMcpConfigStore((state) => state.setSelectedMcp);
  const setSelectedProtected = useMcpConfigStore((state) => state.setSelectedProtected);
  const refreshMcpStatus = useMcpStore((state) => state.refresh);
  const mcpStatuses = useMcpStore((state) => open ? state.getStatusForDirectory(currentDirectory) : EMPTY_MCP_STATUSES);
  const pluginEntries = usePluginsStore((state) => open ? state.entries : EMPTY_PLUGIN_ENTRIES);
  const pluginRegistryInfo = usePluginsStore((state) => open ? state.registryInfo : EMPTY_REGISTRY_INFO);
  const loadPlugins = usePluginsStore((state) => state.loadPlugins);
  const createPluginEntry = usePluginsStore((state) => state.createEntry);
  const deletePluginEntry = usePluginsStore((state) => state.deleteEntry);
  const setSelectedPlugin = usePluginsStore((state) => state.setSelected);
  const skills = useSkillsStore((state) => open ? state.skills : EMPTY_SKILLS);
  const loadSkills = useSkillsStore((state) => state.loadSkills);
  const installSkills = useSkillsCatalogStore((state) => state.installSkills);
  const protectedMcp = useProtectedMcp(currentDirectory, open);
  const { state: protectedState, reload: reloadProtected } = protectedMcp;
  const accounts = useCatalogAccounts(open, currentDirectory, protectedMcp);
  const { protection, currentProject, projects, installed: installedMcp, accountsOf, nextNameOf, targetOf, settle, reset: resetAccounts, adding, setAdding } = accounts;
  const describeProtectedError = useDescribeProtectedError();
  const isBlocked = useIntegrationPolicyBlock(currentDirectory);
  const guests = useGuestsStore((state) => open ? state.guests : EMPTY_GUESTS);

  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [pendingSignInId, setPendingSignInId] = React.useState<string | null>(null);
  const showEntry = React.useCallback((id: string | null) => {
    setSelectedId(id);
    setPendingSignInId(null);
    setAdding(null);
    for (const account of id ? accountsOf(id) : []) {
      if (account.kind === 'configured' && account.directory !== null) void refreshMcpStatus({ directory: account.directory, silent: true });
    }
  }, [accountsOf, refreshMcpStatus, setAdding]);

  const scrollerRef = React.useRef<HTMLElement | null>(null);
  const browseScrollTopRef = React.useRef(0);
  React.useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.scrollTop = selectedId ? 0 : browseScrollTopRef.current;
  }, [selectedId]);
  const [query, setQuery] = React.useState('');
  const [category, setCategory] = React.useState<CatalogCategory | null>(null);
  const [busy, setBusy] = React.useState<CatalogOperation | null>(null);
  const busyId = busy?.id ?? null;
  const [confirm, setConfirm] = React.useState<ConfirmRequest | null>(null);
  const [inputValues, setInputValues] = React.useState<Record<string, Record<string, string>>>({});
  const [tokenValues, setTokenValues] = React.useState<Record<string, string>>({});

  const configuredIn = projects.map(({ path }) => path).sort().join('\n');
  React.useEffect(() => {
    if (!open) return;
    for (const directory of new Set([currentProject, GLOBAL_TARGET, ...configuredIn.split('\n')])) void loadMcpConfigs({ directory });
    void loadPlugins();
    void loadSkills();
    void loadGuestCatalog();
    void refreshMcpStatus({ directory: currentDirectory });
  }, [open, loadMcpConfigs, loadPlugins, loadSkills, refreshMcpStatus, currentDirectory, currentProject, configuredIn]);

  React.useEffect(() => {
    if (!open) {
      setSelectedId(null);
      setPendingSignInId(null);
      browseScrollTopRef.current = 0;
      setQuery('');
      setCategory(null);
      setBusy(null);
      setConfirm(null);
      setInputValues({});
      setTokenValues({});
      resetAccounts();
    }
  }, [open, resetAccounts]);

  const readInput = React.useCallback((entry: CatalogEntry, inputId: string): string => {
    const input = entry.inputs?.find((candidate) => candidate.id === inputId);
    return inputValues[entry.id]?.[inputId] ?? input?.defaultValue ?? '';
  }, [inputValues]);

  const setInputValue = React.useCallback((entryId: string, inputId: string, value: string) => {
    setInputValues((prev) => ({ ...prev, [entryId]: { ...prev[entryId], [inputId]: value } }));
  }, []);

  const readToken = React.useCallback((entry: CatalogEntry): string => tokenValues[entry.id] ?? '', [tokenValues]);
  const setTokenValue = (entryId: string, value: string) => setTokenValues((prev) => ({ ...prev, [entryId]: value }));

  const installedPluginNames = React.useMemo(
    () => new Set(pluginEntries.filter((entry) => entry.parsedKind === 'npm').map((entry) => catalogPluginPackageName(entry.spec))),
    [pluginEntries],
  );
  const catalogSkillKeys = React.useMemo(
    () => new Set(skills
      .filter((skill) => skill.scope === 'user' && skill.source === 'opencode')
      .map((skill) => `${skill.path.split(/[\\/]/).at(-2) ?? ''}\u0000${skill.name}`)),
    [skills],
  );
  const installedGuestIds = React.useMemo(
    () => new Set(guests.map((guest) => guest.id)),
    [guests],
  );

  const isMcpInstalled = React.useCallback((entry: CatalogEntry): boolean => installedMcp.has(entry.id), [installedMcp]);
  const isPluginInstalled = React.useCallback((component: CatalogPluginComponent): boolean =>
    installedPluginNames.has(catalogPluginPackageName(component.spec)), [installedPluginNames]);
  const isSkillInstalled = React.useCallback((component: CatalogSkillComponent): boolean =>
    catalogSkillKeys.has(`${component.skillDir}\u0000${skillReportedName(component)}`), [catalogSkillKeys]);
  const isExtensionInstalled = React.useCallback((guestId: string): boolean =>
    installedGuestIds.has(guestId), [installedGuestIds]);

  const isComponentInstalled = React.useCallback((entry: CatalogEntry, component: CatalogComponent): boolean => {
    if (component.kind === 'mcp') return isMcpInstalled(entry);
    if (component.kind === 'plugin') return isPluginInstalled(component);
    if (component.kind === 'extension') return isExtensionInstalled(component.guestId);
    return isSkillInstalled(component);
  }, [isExtensionInstalled, isMcpInstalled, isPluginInstalled, isSkillInstalled]);

  const isEntryInstalled = React.useCallback((entry: CatalogEntry): boolean =>
    isComponentInstalled(entry, catalogMcpComponent(entry) ?? entry.components[0]), [isComponentInstalled]);

  const installedEntries = React.useMemo(
    () => CATALOG_ENTRIES.filter((entry) => entry.components.some((component) => isComponentInstalled(entry, component))),
    [isComponentInstalled],
  );

  const searchResults = React.useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    if (!normalizedQuery) return null;
    return rankByQuery([...CATALOG_ENTRIES], normalizedQuery, (entry) => [
      entry.name,
      entry.publisher,
      t(entry.descriptionKey),
    ]);
  }, [query, t]);

  const componentKindLabelKey = (component: CatalogComponent): I18nKey => {
    if (component.kind === 'plugin') return 'integrationsCatalog.status.plugin';
    if (component.kind === 'skill') return 'integrationsCatalog.status.skill';
    if (component.kind === 'extension') return 'integrationsCatalog.status.extension';
    if (component.local) return 'integrationsCatalog.status.local';
    if (component.auth === 'token') return 'integrationsCatalog.status.token';
    if (component.auth === 'none') return 'integrationsCatalog.status.noAuth';
    return 'integrationsCatalog.status.oauth';
  };

  const statusOf = React.useCallback((entry: CatalogEntry): CatalogCardStatus => {
    const server = installedMcp.get(entry.id);
    const elsewhere = server?.kind === 'configured' && server.directory !== null;
    const state = server ? installedMcpState(server, { blocked: isBlocked(`mcp:${entry.id}`), runtime: elsewhere ? undefined : mcpStatuses[entry.id] }) : null;
    if (state && state !== 'unknown') {
      const { key, tone } = MCP_STATE_LABELS[state];
      return { label: t(key), tone: tone === 'error' ? 'warning' : tone };
    }
    if (isEntryInstalled(entry)) {
      const plugin = entry.components.find((component): component is CatalogPluginComponent => component.kind === 'plugin');
      if (plugin) {
        const spec = pluginRegistryInfo[plugin.spec];
        if (spec?.kind === 'npm-ok' && spec.hasUpdate) return { label: t('integrationsCatalog.status.updateAvailable'), tone: 'warning' };
      }
      return { label: t('integrationsCatalog.status.installed'), tone: 'success' };
    }
    return { label: t(componentKindLabelKey(entry.components[0])), tone: 'neutral' };
  }, [installedMcp, isBlocked, isEntryInstalled, mcpStatuses, pluginRegistryInfo, t]);

  const selectMcpInSettings = React.useCallback((entry: CatalogEntry, installed = installedMcp.get(entry.id)) => {
    setSettingsPage('mcp');
    if (installed?.kind === 'protected') return setSelectedProtected(installed.card.connection.id);
    if (installed && installed.directory !== null) selectSettingsTarget('opencode', null, installed.directory || null);
    setSelectedMcp(entry.id);
  }, [installedMcp, setSelectedMcp, setSelectedProtected, setSettingsPage]);

  const openInSettings = React.useCallback((entry: CatalogEntry) => {
    const mcp = catalogMcpComponent(entry);
    const plugin = entry.components.find((component): component is CatalogPluginComponent => component.kind === 'plugin');
    if (mcp) {
      selectMcpInSettings(entry);
    } else if (plugin) {
      setSettingsPage('plugins');
      const installed = pluginEntries.find((candidate) => catalogPluginPackageName(candidate.spec) === catalogPluginPackageName(plugin.spec));
      setSelectedPlugin(installed?.id ?? null);
    } else {
      setSettingsPage('skills.catalog');
    }
    setSettingsDialogOpen(true);
  }, [pluginEntries, selectMcpInSettings, setSettingsDialogOpen, setSelectedPlugin, setSettingsPage]);

  const configureComponent = React.useCallback((entry: CatalogEntry, component: CatalogComponent) => {
    if (component.kind === 'skill') return openSkillSettings(skillReportedName(component), currentDirectory);
    if (component.kind === 'mcp') {
      selectMcpInSettings(entry);
    } else if (component.kind === 'plugin') {
      setSettingsPage('plugins');
      const installed = pluginEntries.find((candidate) => catalogPluginPackageName(candidate.spec) === catalogPluginPackageName(component.spec));
      setSelectedPlugin(installed?.id ?? null);
    } else {
      setSettingsPage('extensions');
    }
    setSettingsDialogOpen(true);
  }, [currentDirectory, pluginEntries, selectMcpInSettings, setSettingsDialogOpen, setSelectedPlugin, setSettingsPage]);

  const installEntry = React.useCallback(async (entry: CatalogEntry, only?: CatalogComponent) => {
    const mcp = catalogMcpComponent(entry);
    const target = targetOf(entry);
    const project = mcp ? target.value || null : null;
    setBusy({ id: entry.id, kind: 'install', componentKey: only ? catalogComponentKey(only) : null });
    try {
      let failed = false;
      let signsIn = false;
      let errorDetail: string | null = null;
      const pendingSkills = new Map<string, CatalogSkillComponent[]>();
      for (const component of only ? [only] : mcp && project ? [mcp] : entry.components) {
        if (component.kind === 'mcp') {
          if (isMcpInstalled(entry) && !adding) continue;
          let created: string = entry.id;
          const token = component.auth === 'token' ? readToken(entry) : '';
          const values: Record<string, string> = {};
          for (const input of entry.inputs ?? []) values[input.id] = readInput(entry, input.id);
          const { remote } = component;
          const copied = adding?.copies;
          if (remote && protection.visible && !copied) {
            try {
              created = (await createProtectedConnection({
                ...buildCatalogProtectedDefinition(nextNameOf(entry), { ...component, remote }, values, token),
                use: { name: entry.id, everywhere: !project, directories: project ? [project] : [] },
              }, currentDirectory)).id;
              setTokenValues(({ [entry.id]: _used, ...rest }) => rest);
            } catch (error) {
              if (!(error instanceof Error)) throw error;
              failed = true;
              errorDetail = describeProtectedError(error);
              continue;
            }
            await reloadProtected();
          } else {
            const draft = copied ? copyMcpDraft(copied.server) : buildCatalogMcpDraft(entry, component, values, token);
            if (component.auth === 'oauth' && !copied) draft.url = accountUrl(draft.url, accountsOf(entry.id).map(installedMcpUrl));
            created = draft.url;
            let result: Awaited<ReturnType<typeof createMcp>>;
            try {
              result = await createMcp({ ...draft, scope: project ? 'local' : 'user' }, project ?? GLOBAL_TARGET);
            } catch (error) {
              if (!(error instanceof Error)) throw error;
              result = { ok: false, message: error.message };
            }
            if (!result.ok) {
              failed = true;
              errorDetail = result.message ?? null;
              continue;
            }
            if (!project) await loadMcpConfigs({ force: true, directory: currentProject });
            if (result.reloadFailed) {
              toast.warning(result.message || t('integrationsCatalog.install.success', { name: entry.name }), {
                description: result.warning || undefined,
              });
            }
          }
          settle(entry);
          if (component.auth === 'oauth' && !copied) {
            signsIn = true;
            setSelectedId(entry.id);
            setPendingSignInId(created);
          }
          // OpenCode connects the new server itself once its file watcher reads
          // the config; a connect sent before that answers "not found".
          await Promise.allSettled([currentDirectory, ...(project ? [project] : adding ? [null] : [])].map((directory) => refreshMcpStatus({ directory, silent: true })));
        } else if (component.kind === 'plugin') {
          if (isPluginInstalled(component)) continue;
          const result = await createPluginEntry({ spec: component.spec, scope: 'user' });
          if (!result.ok) failed = true;
        } else if (component.kind === 'extension') {
          if (isExtensionInstalled(component.guestId)) continue;
          const result = await installGuest(component.gitUrl);
          if (!result.ok) {
            failed = true;
            errorDetail = errorDetail ?? result.code;
          }
        } else {
          if (isSkillInstalled(component)) continue;
          const batch = pendingSkills.get(component.source) ?? [];
          batch.push(component);
          pendingSkills.set(component.source, batch);
        }
      }
      for (const [source, batch] of pendingSkills) {
        const response = await installSkills({
          source,
          scope: 'user',
          selections: batch.map((component) => ({ skillDir: component.subpath })),
          conflictPolicy: 'skipAll',
        });
        if (!response.ok) {
          failed = true;
          errorDetail = response.error?.message ?? errorDetail;
        }
      }
      if (failed) {
        toast.error(t('integrationsCatalog.install.failed', { name: entry.name }), {
          description: errorDetail ?? undefined,
        });
      } else if (!signsIn) {
        toast.success(target.name && project && only?.kind !== 'skill'
          ? t('integrationsCatalog.install.successIn', { name: entry.name, project: target.name })
          : t('integrationsCatalog.install.success', { name: entry.name }));
      }
    } finally {
      setBusy(null);
    }
  }, [accountsOf, adding, createMcp, createPluginEntry, currentDirectory, currentProject, describeProtectedError, installSkills, isExtensionInstalled, isMcpInstalled, isPluginInstalled, isSkillInstalled, loadMcpConfigs, nextNameOf, protection.visible, readInput, readToken, refreshMcpStatus, reloadProtected, settle, t, targetOf]);

  const uninstallEntry = React.useCallback(async (entry: CatalogEntry) => {
    setBusy({ id: entry.id, kind: 'uninstall' });
    setConfirm(null);
    try {
      let failed = false;
      let errorDetail: string | null = null;
      let selectionsNotUpdated = false;
      const removed = catalogMcpComponent(entry) ? accountsOf(entry.id) : [];
      const connections = removed.flatMap((account) => account.kind === 'protected' ? [account.card.connection] : []);
      const places = removed.flatMap((account) => account.kind === 'configured' ? account.places : []);
      for (const { directory, scope } of places) {
        if ((await deleteMcp(entry.id, directory ?? currentProject, scope)).ok) continue;
        failed = true;
        errorDetail = t('integrationsCatalog.uninstall.mcpDetail', { name: entry.id });
      }
      if (places.length) await Promise.all([currentProject, GLOBAL_TARGET].map((directory) => loadMcpConfigs({ force: true, directory })));
      if (connections.length) {
        try {
          for (const { id, revision } of connections) {
            if ((await deleteProtectedConnection(id, { expectedRevision: revision })).length > 0) selectionsNotUpdated = true;
          }
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          failed = true;
          errorDetail = describeProtectedError(error);
        }
        await reloadProtected();
        void refreshMcpStatus({ directory: currentDirectory, silent: true });
      }
      for (const component of entry.components) {
        if (component.kind === 'plugin' && isPluginInstalled(component)) {
          const installed = pluginEntries.find((candidate) => catalogPluginPackageName(candidate.spec) === catalogPluginPackageName(component.spec));
          if (installed) {
            const result = await deletePluginEntry(installed.id);
            if (!result.ok) {
              failed = true;
              errorDetail = t('integrationsCatalog.uninstall.pluginDetail', { spec: component.spec });
            }
          }
        }
        if (component.kind === 'extension' && isExtensionInstalled(component.guestId)) {
          const result = await uninstallGuest(component.guestId);
          if (!result.ok) {
            failed = true;
            errorDetail = t('integrationsCatalog.uninstall.extensionDetail', { name: component.guestId });
          }
        }
        if (component.kind === 'skill' && isSkillInstalled(component)) {
          const ok = await useSkillsStore.getState().deleteSkill(component.skillDir, currentDirectory, { scope: 'user', source: 'opencode' });
          if (!ok) {
            failed = true;
            errorDetail = t('integrationsCatalog.uninstall.skillDetail', { name: component.skillDir });
          }
        }
      }
      if (failed) {
        toast.error(t('integrationsCatalog.uninstall.failed', { name: entry.name }), {
          description: errorDetail ?? undefined,
        });
      } else if (selectionsNotUpdated) {
        toast.warning(t('settings.mcp.protected.delete.selectionsNotUpdated'));
      } else {
        toast.success(t('integrationsCatalog.uninstall.success', { name: entry.name }));
      }
    } finally {
      setBusy(null);
    }
  }, [accountsOf, currentDirectory, currentProject, deleteMcp, deletePluginEntry, describeProtectedError, isExtensionInstalled, isPluginInstalled, isSkillInstalled, loadMcpConfigs, pluginEntries, refreshMcpStatus, reloadProtected, t]);

  const canInstallEntry = (entry: CatalogEntry): boolean => {
    const mcp = catalogMcpComponent(entry);
    if (!mcp) return true;
    if (targetOf(entry).value === null) return false;
    if (adding?.copies) return true;
    if (mcp.remote && (protectedState.kind === 'loading' || protection.disabledReason)) return false;
    if (mcp.auth === 'token') {
      const token = readToken(entry);
      return token.trim() !== '' || mcp.remote?.tokenOptional === true;
    }
    return catalogEntryHasAllInputs(entry, Object.fromEntries((entry.inputs ?? []).map((input) => [input.id, readInput(entry, input.id)])));
  };

  const requestInstall = (entry: CatalogEntry) => {
    if (entry.components.some((component) => component.kind === 'plugin')) {
      setConfirm({ kind: 'plugin-install', entry });
      return;
    }
    void installEntry(entry);
  };

  const renderRow = (entry: CatalogEntry): React.ReactNode => (
    <div
      key={entry.id}
      role="button"
      tabIndex={0}
      onClick={() => showEntry(entry.id)}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          showEntry(entry.id);
        }
      }}
      className="group flex min-w-0 cursor-pointer items-center gap-3 rounded-md py-2.5 oc-control-focus outline-none"
    >
      <BrandTile entry={entry} size="md" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-sm font-medium text-foreground">{entry.name}</span>
          {entry.status === 'beta' ? (
            <span className="shrink-0 rounded-full bg-[var(--surface-muted)] px-1.5 typography-micro text-muted-foreground">{t('integrationsCatalog.status.beta')}</span>
          ) : null}
        </div>
        <p className="truncate text-sm text-muted-foreground transition-colors group-hover:text-foreground">{t(entry.descriptionKey)}</p>
      </div>
      <CatalogRowAction
        name={entry.name}
        status={statusOf(entry)}
        connects={Boolean(catalogMcpComponent(entry)?.remote)}
        installed={isEntryInstalled(entry)}
        operation={busy?.id === entry.id ? busy.kind : null}
        onInstall={() => { if (catalogMcpComponent(entry)) showEntry(entry.id); else requestInstall(entry); }}
      />
    </div>
  );

  const renderRows = (entries: readonly CatalogEntry[]): React.ReactNode => (
    <div className="mt-2 grid gap-x-10 [grid-template-columns:repeat(auto-fill,minmax(300px,1fr))]">
      {entries.map((entry) => renderRow(entry))}
    </div>
  );

  const entriesIn = (target: CatalogCategory): CatalogEntry[] =>
    CATALOG_ENTRIES.filter((entry) => entry.categories.includes(target));

  const renderBrowseSections = (): React.ReactNode => {
    if (searchResults) {
      return searchResults.length === 0 ? (
        <p className="py-16 text-center text-sm text-muted-foreground">{t('integrationsCatalog.empty.noMatches', { query: query.trim() })}</p>
      ) : (
        <section>
          <SectionHeading title={t('integrationsCatalog.section.results')} count={searchResults.length} />
          {renderRows(searchResults)}
        </section>
      );
    }
    if (category) {
      const entries = entriesIn(category);
      return (
        <section>
          <SectionHeading title={t(CATEGORY_LABEL_KEY[category])} count={entries.length} />
          {renderRows(entries)}
        </section>
      );
    }
    const featured = CATALOG_FEATURED_IDS.flatMap((id) => {
      const entry = getCatalogEntry(id);
      return entry ? [entry] : [];
    });
    return (
      <div className="flex flex-col gap-10">
        <section>
          <SectionHeading title={t('integrationsCatalog.section.featured')} />
          {renderRows(featured)}
        </section>
        {CATALOG_CATEGORY_ORDER.map((target) => {
          const entries = entriesIn(target);
          if (entries.length === 0) return null;
          return (
            <section key={target}>
              <h2 className="border-b border-[var(--interactive-border)] pb-2.5">
                <button
                  type="button"
                  onClick={() => setCategory(target)}
                  className="group/heading inline-flex items-center gap-1 text-base font-medium text-foreground oc-control-focus outline-none rounded-sm"
                >
                  {t(CATEGORY_LABEL_KEY[target])}
                  <span className="ms-1 text-sm font-normal text-muted-foreground">{entries.length}</span>
                  <Icon name="arrow-right-s" className="size-4 text-muted-foreground transition-transform group-hover/heading:translate-x-0.5 rtl:group-hover/heading:-translate-x-0.5" />
                </button>
              </h2>
              {renderRows(entries)}
            </section>
          );
        })}
      </div>
    );
  };

  const renderBrowse = (): React.ReactNode => (
    <div className="mx-auto w-full max-w-[920px] px-8 pb-12">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <h1 className="min-w-0 text-2xl font-semibold text-foreground">{t('integrationsCatalog.page.title')}</h1>
        <div className="relative w-full max-w-xs">
          <Icon
            name="search"
            className="pointer-events-none absolute inset-s-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('integrationsCatalog.search.placeholder')}
            aria-label={t('integrationsCatalog.search.placeholder')}
            className="ps-8"
          />
        </div>
      </div>

      {searchResults ? null : (
        <div className="mt-4 flex flex-wrap gap-1.5" role="group" aria-label={t('integrationsCatalog.info.category')}>
          <Button variant="chip" size="sm" aria-pressed={category === null} onClick={() => setCategory(null)}>
            {t('integrationsCatalog.category.all')}
          </Button>
          {CATALOG_CATEGORY_ORDER.map((target) => (
            <Button
              key={target}
              variant="chip"
              size="sm"
              aria-pressed={category === target}
              onClick={() => setCategory(category === target ? null : target)}
            >
              {t(CATEGORY_LABEL_KEY[target])}
            </Button>
          ))}
        </div>
      )}

      <div className="mt-8">{renderBrowseSections()}</div>
    </div>
  );

  const renderRail = (): React.ReactNode => (
    <aside className="flex w-56 shrink-0 flex-col border-e border-edge">
      <ScrollableOverlay outerClassName="flex-1 min-h-0" className="p-2" disableHorizontal>
        <button
          type="button"
          onClick={() => showEntry(null)}
          aria-pressed={!selectedEntry}
          className={cn(
            'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start typography-ui-label transition-colors oc-control-focus outline-none',
            !selectedEntry ? 'bg-interactive-selection text-interactive-selection-foreground' : 'text-muted-foreground hover:bg-interactive-hover hover:text-foreground',
          )}
        >
          <Icon name="compass-3" className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{t('integrationsCatalog.rail.discover')}</span>
        </button>

        <div className="mt-5 flex items-baseline gap-1.5 px-2 pb-1.5 typography-micro font-medium text-muted-foreground">
          {t('integrationsCatalog.filter.installed')}
          <span className="text-muted-foreground">{installedEntries.length}</span>
        </div>
        {installedEntries.length === 0 ? (
          <p className="px-2 typography-micro text-muted-foreground">{t('integrationsCatalog.rail.installedEmpty')}</p>
        ) : installedEntries.map((entry) => {
          const selected = selectedId === entry.id;
          const status = statusOf(entry);
          return (
            <button
              key={entry.id}
              type="button"
              onClick={() => showEntry(entry.id)}
              aria-pressed={selected}
              className={cn(
                'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start typography-ui-label transition-colors oc-control-focus outline-none',
                selected ? 'bg-interactive-selection text-interactive-selection-foreground' : 'text-foreground hover:bg-interactive-hover',
              )}
            >
              <BrandTile entry={entry} size="sm" />
              <span className="min-w-0 flex-1 truncate">{entry.name}</span>
              {status.tone === 'warning' ? (
                <span className="size-1.5 shrink-0 rounded-full bg-[var(--status-warning)]" title={status.label} aria-label={status.label} />
              ) : null}
            </button>
          );
        })}
      </ScrollableOverlay>
    </aside>
  );

  const renderInstallButton = (entry: CatalogEntry): React.ReactNode => {
    const isBusy = busyId === entry.id;
    const isInstalling = isBusy && busy?.kind === 'install';
    const connects = Boolean(catalogMcpComponent(entry)?.remote);
    return (
      <Button size="lg" className="self-start" disabled={isBusy || !canInstallEntry(entry)} aria-busy={isInstalling}
        onClick={() => { if (adding) void installEntry(entry, catalogMcpComponent(entry)); else requestInstall(entry); }}>
        <ButtonFeedback state={isInstalling ? 'pending' : null}>
          {connects ? null : <Icon name="add" className="size-4" />}
          {t(connects ? 'settings.mcp.page.actions.connect' : 'integrationsCatalog.action.install')}
        </ButtonFeedback>
      </Button>
    );
  };

  const renderSetup = (entry: CatalogEntry, mcp: CatalogMcpComponent): React.ReactNode => (
    <CatalogSetup
      key={entry.id}
      entry={entry}
      mcp={mcp}
      inputOf={(id) => readInput(entry, id)}
      onInput={(id, value) => setInputValue(entry.id, id, value)}
      token={readToken(entry)}
      onToken={(value) => setTokenValue(entry.id, value)}
      copying={Boolean(adding?.copies)}
      target={targetOf(entry)}
      unavailable={mcp.remote ? protection.disabledReason : null}
      onRetry={() => void reloadProtected()}
      installButton={adding ? (
        <div className="flex items-center gap-2">
          {renderInstallButton(entry)}
          <Button size="lg" variant="ghost" disabled={busyId === entry.id} onClick={() => setAdding(null)}>{t('settings.common.actions.cancel')}</Button>
        </div>
      ) : renderInstallButton(entry)}
    >
      {renderComponentRow(entry, mcp, adding?.copies ?? undefined)}
    </CatalogSetup>
  );

  const renderConnections = (entry: CatalogEntry, mcp: CatalogMcpComponent): React.ReactNode => {
    const { projects: offered, offersGlobal } = targetOf(entry);
    const connected = accountsOf(entry.id);
    const addsAccount = connected.some(({ kind }) => kind === 'protected') ? mcp.auth !== 'none' && offered.length > 1
      : mcp.auth === 'oauth' && (offersGlobal || offered.length > 0);
    return (
      <div className="flex flex-col gap-3">
        {connected.map((account) => {
          const usedIn = accounts.usedIn(account);
          const manage = () => { selectMcpInSettings(entry, account); setSettingsDialogOpen(true); };
          const change = account.kind === 'protected' ? { labelKey: 'integrationsCatalog.accounts.change' as const, onSelect: manage }
            : targetOf(entry, account).projects.length > 0 && !usedIn.everywhere ? { labelKey: 'integrationsCatalog.accounts.addProject' as const, onSelect: () => setAdding({ copies: account }) } : null;
          return (
            <CatalogAccount
              key={installedMcpKey(account)} installed={account} entry={entry} mcp={mcp} directory={currentDirectory} usedIn={usedIn}
              autoStart={pendingSignInId === installedMcpKey(account)} onProtectedChange={reloadProtected} change={change} onManage={manage}
            >
              {renderComponentRow(entry, mcp, account)}
            </CatalogAccount>
          );
        })}
        {adding ? renderSetup(entry, mcp) : addsAccount ? (
          <Button variant="outline" size="sm" className="self-start" onClick={() => setAdding({ copies: null })}>
            <Icon name="add" className="size-4" />
            {t('integrationsCatalog.accounts.add')}
          </Button>
        ) : null}
      </div>
    );
  };

  const renderComponentRow = (entry: CatalogEntry, component: CatalogComponent, server = installedMcp.get(entry.id)): React.ReactNode => {
    const componentInstalled = isComponentInstalled(entry, component);
    const isInstalling = busy?.id === entry.id && busy.kind === 'install'
      && (busy.componentKey === null || busy.componentKey === catalogComponentKey(component));
    const href = catalogComponentHref(component);
    const detail = component.kind === 'mcp'
      ? component.remote
        ? (server && installedMcpUrl(server)) ?? interpolateCatalogTokens(component.remote.url, Object.fromEntries((entry.inputs ?? []).map((input) => [input.id, readInput(entry, input.id)])))
        : component.local?.command.join(' ') ?? null
      : component.kind === 'skill'
        ? `${component.source} · ${component.subpath}`
        : component.kind === 'plugin'
          ? [component.spec, component.license].filter(Boolean).join(' · ')
          : component.gitUrl;

    return (
      <div key={catalogComponentKey(component)} className="flex items-center gap-3 py-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-muted)] text-muted-foreground">
          <Icon name={COMPONENT_ICON[component.kind]} className="size-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm text-foreground">{catalogComponentName(entry, component)}</div>
          {detail ? <div className="truncate font-mono text-xs text-muted-foreground" dir="ltr">{detail}</div> : null}
          {component.kind === 'skill' && component.termsUrl ? (
            <a href={component.termsUrl} target="_blank" rel="noreferrer" className="mt-0.5 inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground">
              {t('integrationsCatalog.component.terms')}
              <Icon name="external-link" className="size-3" />
            </a>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {componentInstalled ? (
            <>
              <span className="me-1 flex items-center gap-1 typography-micro text-muted-foreground">
                <Icon name="check" className="size-3.5 text-[var(--status-success)]" />
                {t('integrationsCatalog.status.installed')}
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="size-7 text-muted-foreground hover:text-foreground"
                aria-label={t('integrationsCatalog.action.configure')}
                title={t('integrationsCatalog.action.configure')}
                onClick={() => configureComponent(entry, component)}
              >
                <Icon name="settings-3" className="size-4" />
              </Button>
            </>
          ) : isEntryInstalled(entry) ? (
            <Button
              variant="outline"
              size="xs"
              className="me-1"
              disabled={busyId === entry.id}
              aria-busy={isInstalling}
              onClick={() => {
                if (component.kind === 'plugin') setConfirm({ kind: 'plugin-install', entry, component });
                else void installEntry(entry, component);
              }}
            >
              <ButtonFeedback state={isInstalling ? 'pending' : null}>{t('integrationsCatalog.action.install')}</ButtonFeedback>
            </Button>
          ) : null}
          {href ? (
            <Button variant="ghost" size="icon" className="size-7 text-muted-foreground hover:text-foreground" asChild>
              <a href={href} target="_blank" rel="noreferrer" aria-label={t('integrationsCatalog.info.source')} title={t('integrationsCatalog.info.source')}>
                <Icon name="external-link" className="size-4" />
              </a>
            </Button>
          ) : null}
        </div>
      </div>
    );
  };

  const renderComponentGroup = (entry: CatalogEntry, kind: Exclude<CatalogComponent['kind'], 'mcp'>, titleKey: I18nKey): React.ReactNode => {
    const components = entry.components.filter((component) => component.kind === kind);
    if (components.length === 0) return null;
    return (
      <section key={kind}>
        <SectionHeading title={t(titleKey)} count={components.length} />
        <div className="divide-y divide-[var(--interactive-border)]">
          {components.map((component) => renderComponentRow(entry, component))}
        </div>
      </section>
    );
  };

  const renderHeaderActions = (entry: CatalogEntry): React.ReactNode => {
    const isBusy = busyId === entry.id;
    const isUninstalling = isBusy && busy?.kind === 'uninstall';
    const isInstallingEntry = busy?.id === entry.id && busy.kind === 'install' && busy.componentKey === null;
    const mcp = catalogMcpComponent(entry);
    if (isInstallingEntry || (!isEntryInstalled(entry) && !isUninstalling)) return mcp ? null : renderInstallButton(entry);
    return (
      <div className="flex items-center gap-1.5">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="size-9 text-muted-foreground hover:text-foreground" disabled={isBusy} aria-busy={isUninstalling} aria-label={t('integrationsCatalog.action.more')}>
              {isUninstalling ? <Spinner className="size-4" /> : <Icon name="more" className="size-4" />}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {mcp ? (
              <DropdownMenuItem onSelect={() => openInSettings(entry)}>
                <Icon name="settings-3" className="size-4" />
                <span>{t('integrationsCatalog.action.manage')}</span>
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem variant="destructive" onSelect={() => setConfirm({ kind: 'uninstall', entry })}>
              <Icon name="delete-bin" className="size-4" />
              <span>{t('integrationsCatalog.action.uninstall')}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {mcp ? null : (
          <Button variant="outline" size="lg" onClick={() => openInSettings(entry)}>
            <Icon name="settings-3" className="size-4" />
            {t('integrationsCatalog.action.manage')}
          </Button>
        )}
      </div>
    );
  };

  const renderDetail = (entry: CatalogEntry): React.ReactNode => {
    const status = statusOf(entry);
    const mcp = catalogMcpComponent(entry);
    const installed = isEntryInstalled(entry);
    const mcpInstalled = Boolean(mcp) && isMcpInstalled(entry);
    const sources = [...new Set(entry.components.flatMap((component) => component.kind === 'skill' ? [component.source] : []))];

    return (
      <div className="mx-auto w-full max-w-3xl px-8 pb-12 pt-4">
        <nav className="flex items-center gap-1 text-sm" aria-label={t('integrationsCatalog.page.title')}>
          <button type="button" onClick={() => showEntry(null)} className="rounded-sm text-muted-foreground transition-colors hover:text-foreground oc-control-focus outline-none">
            {t('integrationsCatalog.page.title')}
          </button>
          <Icon name="arrow-right-s" className="size-4 text-muted-foreground" />
          <span className="truncate text-foreground">{entry.name}</span>
        </nav>

        <header className="mt-8">
          <BrandTile entry={entry} size="lg" />
          <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <h1 className="text-2xl font-semibold text-foreground">{entry.name}</h1>
              <p className="mt-1 text-sm text-muted-foreground">{t(entry.descriptionKey)}</p>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  {entry.publisher}
                  <Icon name="verified-badge" className="size-4 text-[var(--status-info)]" aria-label={t('integrationsCatalog.detail.official')} />
                </span>
                {installed && !mcp ? <CatalogStatus label={status.label} tone={status.tone} />
                  : entry.status === 'beta' ? <CatalogStatus label={t('integrationsCatalog.status.beta')} tone="neutral" /> : null}
              </div>
            </div>
            <div className="flex shrink-0 items-center">{renderHeaderActions(entry)}</div>
          </div>
        </header>

        <div className="mt-10 flex flex-col gap-10">
          {mcp && !mcpInstalled ? renderSetup(entry, mcp) : null}
          {mcp && mcpInstalled ? renderConnections(entry, mcp) : null}

          <section className="flex flex-col gap-3">
            <SectionHeading title={t('integrationsCatalog.detail.about')} />
            <p className="text-sm leading-relaxed text-foreground">{t(entry.detailsKey)}</p>
          </section>

          {renderComponentGroup(entry, 'skill', 'integrationsCatalog.group.skills')}
          {renderComponentGroup(entry, 'plugin', 'integrationsCatalog.group.plugin')}
          {renderComponentGroup(entry, 'extension', 'integrationsCatalog.group.extension')}

          <section className="flex flex-col gap-3">
            <SectionHeading title={t('integrationsCatalog.detail.info')} />
            <dl className="grid grid-cols-[minmax(8rem,max-content)_1fr] gap-x-8 gap-y-2.5 text-sm">
              <dt className="text-muted-foreground">{t('integrationsCatalog.info.developer')}</dt>
              <dd className="min-w-0 text-foreground">{entry.publisher}</dd>
              <dt className="text-muted-foreground">{t('integrationsCatalog.info.category')}</dt>
              <dd className="min-w-0 text-foreground">{entry.categories.map((target) => t(CATEGORY_LABEL_KEY[target])).join(', ')}</dd>
              {mcp ? (
                <>
                  <dt className="text-muted-foreground">{t('integrationsCatalog.info.auth')}</dt>
                  <dd className="min-w-0 text-foreground">{t(componentKindLabelKey(mcp))}</dd>
                </>
              ) : null}
              <dt className="text-muted-foreground">{t('integrationsCatalog.info.website')}</dt>
              <dd className="min-w-0">
                <a href={entry.homepage} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-center gap-1 text-foreground transition-colors hover:text-[var(--primary-text)]">
                  <span className="truncate" dir="ltr">{entry.homepage.replace(/^https?:\/\//, '')}</span>
                  <Icon name="external-link" className="size-3.5 shrink-0 text-muted-foreground" />
                </a>
              </dd>
              {sources.map((source) => (
                <React.Fragment key={source}>
                  <dt className="text-muted-foreground">{t('integrationsCatalog.info.source')}</dt>
                  <dd className="min-w-0">
                    <a href={`https://github.com/${source}`} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-center gap-1 font-mono text-xs text-foreground transition-colors hover:text-[var(--primary-text)]" dir="ltr">
                      <span className="truncate">{source}</span>
                      <Icon name="external-link" className="size-3.5 shrink-0 text-muted-foreground" />
                    </a>
                  </dd>
                </React.Fragment>
              ))}
            </dl>
          </section>

          <p className="text-xs leading-relaxed text-muted-foreground">{t('integrationsCatalog.detail.dataNote')}</p>
        </div>
      </div>
    );
  };

  const selectedEntry = selectedId ? getCatalogEntry(selectedId) : undefined;

  if (!open) return null;

  return (
    <div className="absolute inset-0 z-10 flex bg-background">
      {renderRail()}

      <ScrollableOverlay
        as="main"
        ref={scrollerRef}
        outerClassName="min-w-0 flex-1"
        onScroll={(event) => {
          if (!selectedId) browseScrollTopRef.current = event.currentTarget.scrollTop;
        }}
        disableHorizontal
      >
        {selectedEntry ? renderDetail(selectedEntry) : renderBrowse()}
      </ScrollableOverlay>

      {confirm ? (
        <CatalogConfirm
          request={confirm}
          busy={busyId === confirm.entry.id}
          accounts={accountsOf(confirm.entry.id)}
          onClose={() => setConfirm(null)}
          onInstall={installEntry}
          onUninstall={uninstallEntry}
        />
      ) : null}
    </div>
  );
}
