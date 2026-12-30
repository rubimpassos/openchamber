import React from 'react';
import { useMcpProjectLocalCapability } from '@/components/sections/mcp/mcpScope';
import { protectedScopeAvailability, type useProtectedMcp } from '@/components/sections/mcp/protectedMcp';
import { protectedCards, type ProtectedCard } from '@/components/sections/mcp/protectedMcpCards';
import { connectionUse } from '@/components/sections/mcp/protectedMcpUse';
import { GLOBAL_TARGET } from '@/components/sections/shared/projectTarget';
import { useLocalProjects } from '@/hooks/useLocalProjects';
import { useI18n } from '@/lib/i18n';
import { catalogMcpComponent, type CatalogEntry } from '@/lib/integrations-catalog/registry';
import { formatDirectoryName } from '@/lib/utils';
import { resolveProjectDirectory } from '@/stores/config/worktreeProjects';
import { selectMcpServersForDirectory, useMcpConfigStore } from '@/stores/useMcpConfigStore';
import { useUIStore } from '@/stores/useUIStore';
import { configuredMcpAccounts, installedMcpServers, type ConfiguredMcp, type InstalledMcp } from './installedMcp';

type Adding = { readonly copies: ConfiguredMcp | null };

const EMPTY_CARDS: ProtectedCard[] = [];
const EMPTY_SERVERS: ReturnType<typeof useMcpConfigStore.getState>['serversByDirectory'] = {};

export const useCatalogAccounts = (
  open: boolean, directory: string | null, { state, projects: selections }: Pick<ReturnType<typeof useProtectedMcp>, 'state' | 'projects'>,
) => {
  const { t, locale } = useI18n();
  const projects = useLocalProjects();
  const currentProject = resolveProjectDirectory(directory);
  const openedFor = useUIStore((store) => store.integrationsCatalogTarget);
  const serversByDirectory = useMcpConfigStore((store) => open ? store.serversByDirectory : EMPTY_SERVERS);
  const projectLocal = useMcpProjectLocalCapability();
  const protection = protectedScopeAvailability(state);
  const [adding, setAdding] = React.useState<Adding | null>(null);
  const [chosen, setChosen] = React.useState<Record<string, string>>({});

  const status = open && state.kind === 'ready' ? state.status : null;
  const cards = React.useMemo(() => status?.service.state === 'available'
    ? protectedCards(status, status.service.status.connections, selections) : EMPTY_CARDS, [selections, status]);
  const configured = React.useMemo(() => {
    const elsewhere = projects.filter(({ path }) => path !== currentProject)
      .map(({ path }) => ({ directory: path, servers: selectMcpServersForDirectory({ serversByDirectory }, path) }));
    return configuredMcpAccounts(
      selectMcpServersForDirectory({ serversByDirectory }, currentProject), elsewhere, selectMcpServersForDirectory({ serversByDirectory }, GLOBAL_TARGET),
    );
  }, [currentProject, projects, serversByDirectory]);
  const installed = React.useMemo(() => installedMcpServers(cards, configured), [cards, configured]);
  const cardsOf = React.useCallback((id: string): ProtectedCard[] => {
    const seen = new Set<string>();
    return cards.filter(({ name, connection }) => name === id && !seen.has(connection.id) && seen.add(connection.id));
  }, [cards]);
  const accountsOf = React.useCallback((id: string): readonly InstalledMcp[] =>
    [...cardsOf(id).map((card) => ({ kind: 'protected', card } as const)), ...configured.get(id) ?? []], [cardsOf, configured]);

  const nextNameOf = React.useCallback((entry: CatalogEntry): string => {
    const taken = new Set(cards.map(({ connection }) => connection.name));
    let name: string = entry.id;
    for (let count = 2; taken.has(name); count += 1) name = `${entry.id}-${count}`;
    return name;
  }, [cards]);
  const settle = React.useCallback((entry: CatalogEntry) => {
    setAdding(null);
    setChosen(({ [entry.id]: _saved, ...rest }) => rest);
  }, []);
  const reset = React.useCallback(() => {
    setAdding(null);
    setChosen({});
  }, []);

  const placesOf = React.useCallback((accounts: readonly ConfiguredMcp[]) => {
    const places = accounts.flatMap((account) => account.places);
    return {
      everywhere: places.some(({ scope }) => scope === 'user'),
      directories: places.flatMap(({ directory: place, scope }) => scope === 'user' ? [] : place ?? currentProject ?? []),
    };
  }, [currentProject]);

  const targetOf = React.useCallback((entry: CatalogEntry, copies = adding?.copies) => {
    const protects = Boolean(catalogMcpComponent(entry)?.remote) && protection.visible && !copies;
    const places = placesOf(configured.get(entry.id) ?? []);
    const taken = projects.flatMap(({ path }) => places.directories.includes(path)
      || selectMcpServersForDirectory({ serversByDirectory }, path).some(({ name, scope }) => name === entry.id && scope === 'project') ? [path] : []);
    const otherAccounts = (selections?.projects ?? []).flatMap(({ directory: project, servers }) =>
      servers?.[entry.id] && !servers[entry.id].disabled ? [project] : []);
    const offersGlobal = selections?.global[entry.id] === undefined && !places.everywhere && (!protects || taken.length === 0);
    const free = projects.filter(({ path }) => !taken.includes(path) && (protects || !otherAccounts.includes(path)));
    const offered = (protects ? !places.everywhere : projectLocal) ? free : [];
    const settled = protects || projectLocal !== null || projects.length === 0;
    const isFree = (path: string | null) => path === GLOBAL_TARGET ? offersGlobal
      : offered.some((project) => project.path === path) && !otherAccounts.includes(path ?? GLOBAL_TARGET);
    const value = chosen[entry.id] ?? [openedFor, currentProject, ...(settled && offered.length === 0 ? [GLOBAL_TARGET] : [])].find(isFree) ?? null;
    const chosenProject = projects.find(({ path }) => path === value);
    return {
      value,
      name: chosenProject ? chosenProject.label?.trim() || formatDirectoryName(chosenProject.path) : null,
      offersGlobal,
      projects: offered.map((project) => otherAccounts.includes(project.path)
        ? { ...project, label: `${project.label?.trim() || formatDirectoryName(project.path)} · ${t('settings.mcp.use.otherConnection')}` } : project),
      onChange: (path: string) => setChosen((previous) => ({ ...previous, [entry.id]: path })),
    };
  }, [adding, chosen, configured, currentProject, openedFor, placesOf, projectLocal, projects, protection.visible, selections, serversByDirectory, t]);

  const usedIn = (server: InstalledMcp) => {
    const use = server.kind === 'protected' ? selections && connectionUse(selections, server.card.name, server.card.connection.id)
      : { ...placesOf([server]), except: placesOf((configured.get(server.server.name) ?? []).filter((account) => account !== server)).directories };
    if (!use) return { everywhere: false, directories: [], label: null };
    const names = projects.filter(({ path }) => use.directories.includes(path)).map(({ label, path }) => label?.trim() || formatDirectoryName(path));
    const label = use.everywhere ? t(use.except.length ? 'settings.mcp.use.otherProjects' : 'settings.mcp.use.everywhere')
      : names.length ? new Intl.ListFormat(locale, { type: 'conjunction' }).format(names) : t('settings.mcp.protected.use.unused');
    return { everywhere: use.everywhere, directories: use.directories, label };
  };

  return { protection, currentProject, projects, installed, accountsOf, nextNameOf, adding, setAdding, settle, reset, targetOf, usedIn };
};
