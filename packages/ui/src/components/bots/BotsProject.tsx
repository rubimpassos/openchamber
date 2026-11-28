import React from 'react';
import { newBotDraft } from '@/lib/bots/config';
import { ProjectLabel } from '@/components/layout/ProjectRailPage';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { BotsApiError, fetchBotDefinitions, fetchBots, runBot, saveBotDefinitions } from '@/lib/botsApi';
import type { BotDefinition } from '@/lib/bots/config';
import type { ProjectEntry } from '@/lib/api/types';
import { isTerminalBotItem, type BotItem } from '@/lib/bots/items';
import { useI18n } from '@/lib/i18n';
import { getBotsRuntime } from '@/lib/botsRuntime';
import { useUIStore } from '@/stores/useUIStore';
import { BotEditor } from './BotEditor';
import { BotItemDetail } from './BotItemDetail';
import { BotItemCreate } from './BotItemCreate';
import { BotIdentities } from './BotIdentities';
import { BotWorkspace } from './BotWorkspace';
import { BotPage, BotsOverview } from './BotsOverview';
import { BotsNav, BotsShell, type BotsPlace } from './BotsShell';
import { useBotResource, useBotsRefresh } from './useBotRequest';

type Origin = { readonly kind: 'home' } | { readonly kind: 'bot'; readonly botId: string };
type View = Origin
  | { readonly kind: 'editor'; readonly bot: BotDefinition; readonly from: Origin; readonly revision: number | undefined }
  | { readonly kind: 'create'; readonly projectId: string; readonly botId?: string; readonly from: Origin }
  | { readonly kind: 'item'; readonly projectId: string; readonly item: BotItem; readonly archived: boolean; readonly from: Origin };
const HOME: Origin = { kind: 'home' };
const originOf = (view: View): Origin => view.kind === 'home' || view.kind === 'bot' ? view : view.from;
const identityOf = (view: View): string => {
  switch (view.kind) {
    case 'home': return 'home';
    case 'bot': return `bot:${view.botId}`;
    case 'editor': return `editor:${view.bot.id}`;
    case 'create': return 'create';
    case 'item': return `item:${view.item.id}:${view.archived}`;
  }
};

export function BotsProject({ project, onLeave, initialItemId, initialBotId, initialNewBot = false, layout = 'page', picker }: {
  readonly project: ProjectEntry | undefined; readonly onLeave: () => void; readonly initialItemId?: string; readonly initialBotId?: string; readonly initialNewBot?: boolean;
  readonly layout?: 'page' | 'mobile'; readonly picker?: React.ReactNode;
}) {
  const { t } = useI18n();
  const projectId = project?.id ?? null;
  const load = React.useCallback(() => projectId === null ? Promise.resolve(null) : fetchBots(projectId), [projectId]);
  const read = useBotResource(load);
  const snapshot = read.data;
  const definitions = useBotResource(fetchBotDefinitions);
  const bots = definitions.data?.definitions;
  const { refresh: refreshProject } = read;
  const { refresh: refreshDefinitions } = definitions;
  const refresh = React.useCallback(() => { refreshProject(); refreshDefinitions(); }, [refreshProject, refreshDefinitions]);
  const [tab, setTab] = React.useState('bots');
  const [opened, setView] = React.useState<View>(HOME);
  const view = (opened.kind === 'create' || opened.kind === 'item') && opened.projectId !== projectId ? opened.from : opened;
  const [managingIdentities, setManagingIdentities] = React.useState(false);
  const [identitiesVersion, setIdentitiesVersion] = React.useState(0);
  const [targetUnavailable, setTargetUnavailable] = React.useState(false);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const identity = view.kind === 'editor' ? identityOf(view) : `${identityOf(view)}:${tab}:${projectId}`;
  React.useLayoutEffect(() => { if (scrollRef.current) scrollRef.current.scrollTop = 0; }, [identity]);
  useBotsRefresh(projectId, refresh, layout === 'page' || view.kind === 'home' || view.kind === 'bot');
  React.useEffect(() => {
    const settle = (next: View, unavailable: boolean) => {
      setView(next);
      setTargetUnavailable(unavailable);
      useUIStore.getState().setBotsPageTarget(null);
    };
    if (initialNewBot) { settle({ kind: 'editor', bot: newBotDraft(), from: HOME, revision: undefined }, false); return; }
    if (initialBotId) {
      const bot = bots?.find((entry) => entry.id === initialBotId);
      if (bots) settle(bot ? { kind: 'editor', bot, from: HOME, revision: definitions.data?.revision } : HOME, !bot);
      return;
    }
    if (!initialItemId) return;
    if (projectId === null) { settle(HOME, true); return; }
    if (!snapshot) return;
    const item = snapshot.items.find((entry) => entry.id === initialItemId);
    settle(item ? { kind: 'item', projectId, item, archived: false, from: HOME } : HOME, !item);
  }, [initialNewBot, initialItemId, initialBotId, snapshot, bots, projectId, definitions.data?.revision]);
  const writeBots = async (edit: (current: readonly BotDefinition[]) => readonly BotDefinition[], revision: number | undefined) => {
    const current = definitions.data;
    if (!current) throw new Error('Bot definitions are not loaded');
    const runtime = getBotsRuntime();
    try {
      const result = await saveBotDefinitions(edit(current.definitions), revision ?? current.revision);
      if (runtime.signal.aborted) return;
      definitions.replace(result);
      refreshProject();
    } catch (failure) {
      if (failure instanceof BotsApiError && failure.code === 'BOT_DEFINITIONS_CHANGED') refreshDefinitions();
      throw failure;
    }
  };
  const projectBots = snapshot?.config.definitions ?? [];
  const shownBots = bots ?? projectBots;
  const origin = originOf(view);
  const editBot = (bot: BotDefinition) => setView({ kind: 'editor', bot, from: origin, revision: definitions.data?.revision });
  const back = () => { setView(origin); refreshProject(); };
  const create = (botId?: string) => { if (projectId !== null) setView({ kind: 'create', projectId, botId, from: origin }); };
  const openItem = (item: BotItem, archived: boolean) => { if (projectId !== null) setView({ kind: 'item', projectId, item, archived, from: origin }); };
  const workspace = view.kind === 'item' && (view.item.conversation !== undefined || (!view.archived && !isTerminalBotItem(view.item)));
  const place: BotsPlace = view.kind === 'item' ? { kind: 'item', itemId: view.item.id } : origin;
  const shownBot = view.kind === 'bot' ? shownBots.find((bot) => bot.id === view.botId) : undefined;
  const showsWork = view.kind === 'home' ? tab !== 'bots' && tab !== 'identities' : view.kind !== 'editor';

  const overview = <BotsOverview projectId={projectId} picker={picker} snapshot={snapshot} bots={bots ?? null} presets={definitions.data?.presets ?? []}
    tab={tab} onTab={setTab}
    status={{ busy: read.busy || definitions.busy, failed: definitions.error, workFailed: read.error, unavailable: targetUnavailable }} onRefresh={refresh}
    onConfig={(config) => { if (snapshot) read.replace({ ...snapshot, config }); }}
    onEditBot={editBot} onOpenBot={(botId) => setView({ kind: 'bot', botId })}
    onCreate={() => create()} onOpenItem={openItem} />;
  const content = (() => {
    switch (view.kind) {
      case 'home': return overview;
      case 'bot': return shownBot ? <BotPage key={`${shownBot.id}:${projectId}`} bot={shownBot} picker={picker}
        work={project ? { access: shownBot.projects[project.id], items: snapshot?.items.filter((item) => item.botId === shownBot.id) ?? null,
          canCreate: projectBots.some((bot) => bot.id === shownBot.id && bot.enabled), failed: read.error } : null}
        onBack={() => setView(HOME)} onCreate={() => create(shownBot.id)}
        onRun={async () => { if (projectId !== null) { await runBot(projectId, shownBot.id); refreshProject(); } }}
        onEdit={() => editBot(shownBot)} onOpenItem={(item) => openItem(item, false)} /> : overview;
      case 'editor': return <>
        <BotEditor key={view.bot.id} catalog={project ? { projectId: project.id, directory: project.path } : null} initial={view.bot}
          onSave={(bot, retry) => writeBots((current) => current.some((entry) => entry.id === bot.id)
            ? current.map((entry) => entry.id === bot.id ? bot : entry) : [...current, bot], retry ? undefined : view.revision)}
          onRemove={bots?.some((bot) => bot.id === view.bot.id)
            ? (retry) => writeBots((current) => current.filter((bot) => bot.id !== view.bot.id), retry ? undefined : view.revision) : undefined}
          onClose={() => setView(view.from)} identitiesVersion={identitiesVersion} onManageIdentities={() => setManagingIdentities(true)} />
        <Dialog open={managingIdentities} onOpenChange={(open) => { setManagingIdentities(open); if (!open) setIdentitiesVersion((version) => version + 1); }}>
          <DialogContent className="max-w-3xl max-h-[90dvh] overflow-y-auto"><DialogTitle>{t('bots.identities')}</DialogTitle>{managingIdentities && project ? <BotIdentities projectId={project.id} /> : null}</DialogContent>
        </Dialog>
      </>;
      case 'create': return <div className="space-y-4">
        {project ? <p className="flex min-w-0 typography-meta text-muted-foreground"><ProjectLabel project={project} /></p> : null}
        <BotItemCreate projectId={view.projectId} bots={projectBots} botId={view.botId} onClose={() => setView(view.from)}
          onCreated={(item) => { setView({ kind: 'item', projectId: view.projectId, item, archived: false, from: view.from }); refreshProject(); }} />
      </div>;
      case 'item': return workspace
        ? <BotWorkspace key={view.item.id} projectId={view.projectId} bot={shownBots.find((bot) => bot.id === view.item.botId)} initial={view.item} archived={view.archived} layout={layout} onBack={back} onLeave={onLeave} />
        : <BotItemDetail key={view.item.id} projectId={view.projectId} initial={view.item} archived={view.archived} onBack={back} onLeave={onLeave} />;
    }
  })();

  return <BotsShell layout={layout} full={workspace} scrollRef={scrollRef}
    nav={<BotsNav bots={shownBots} items={showsWork ? snapshot?.items ?? [] : []} place={place} onNavigate={(next) => {
      if (next.kind !== 'item') setView(next);
      else if (projectId !== null) setView({ kind: 'item', projectId, item: next.item, archived: false, from: origin.kind === 'bot' && origin.botId === next.item.botId ? origin : HOME });
    }} />}>
    {content}
  </BotsShell>;
}
