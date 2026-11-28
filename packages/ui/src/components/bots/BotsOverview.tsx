import React from 'react';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/icon/Icon';
import { SortableTabsStrip } from '@/components/ui/sortable-tabs-strip';
import { SettingsSection, SettingsStackedField, SettingsTwoColumn } from '@/components/sections/shared/SettingsSection';
import { NumberInput } from '@/components/ui/number-input';
import { z } from 'zod';
import { BotsApiError, type BotsSnapshot } from '@/lib/botsApi';
import { botDefinitionSchema, botsConfigSchema, newBotDraft, type BotAccess, type BotDefinition } from '@/lib/bots/config';
import { getBotsRuntime } from '@/lib/botsRuntime';
import { runtimeFetch } from '@/lib/runtime-fetch';
import type { BotItem } from '@/lib/bots/items';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { BotArchive } from './BotArchive';
import { BotAvatar } from './BotAvatar';
import { BotIdentities } from './BotIdentities';
import { BotItemList } from './BotItemList';
import { BotPolicy } from './BotPolicy';
import { BotAccessLabel } from './BotProjectsFields';
import { NewDemandButton } from './BotsShell';
import { useBotAction } from './useBotRequest';

const presetLabels = new Map<string, I18nKey>([
  ['jira-bugs', 'bots.preset.jira-bugs'], ['security-infra', 'bots.preset.security-infra'],
  ['dependencies', 'bots.preset.dependencies'], ['performance', 'bots.preset.performance'], ['repository-rules', 'bots.preset.repository-rules'],
]);

type Status = { readonly busy: boolean; readonly failed: boolean; readonly workFailed: boolean; readonly unavailable: boolean };
type Work = {
  readonly projectId: string | null; readonly picker?: React.ReactNode; readonly snapshot: BotsSnapshot | null;
  readonly onConfig: (config: BotsSnapshot['config']) => void;
  readonly onCreate: () => void; readonly onOpenItem: (item: BotItem, archived: boolean) => void;
};
type Props = Work & {
  readonly bots: readonly BotDefinition[] | null; readonly presets: readonly BotDefinition[];
  readonly status: Status; readonly tab: string; readonly onTab: (tab: string) => void; readonly onRefresh: () => void;
  readonly onEditBot: (bot: BotDefinition) => void; readonly onOpenBot: (botId: string) => void;
};
type WorkTab = 'items' | 'audit' | 'rules' | 'archive';
const isBotWorkTab = (tab: string): tab is WorkTab => tab === 'items' || tab === 'audit' || tab === 'rules' || tab === 'archive';

function NoProject() {
  const { t } = useI18n();
  return <p className="typography-meta text-muted-foreground">{t('bots.noProject')}</p>;
}

export function BotsOverview({ bots, presets, status, tab, onTab, onRefresh, onEditBot, onOpenBot, ...work }: Props) {
  const { t } = useI18n();
  const alerting = status.failed || status.unavailable;
  return <div className="min-w-0 @container space-y-4">
    <div className="flex min-w-0 items-center gap-2">
      <Button size="sm" onClick={() => onEditBot(newBotDraft())} disabled={!bots}>{t('bots.newBot')}</Button>
      <Button size="sm" variant="ghost" className="ms-auto" disabled={status.busy} onClick={onRefresh} aria-label={t('bots.refresh')}><Icon name="refresh" className="size-4" /></Button>
    </div>
    <div className="min-h-5 typography-meta" role={alerting ? 'alert' : 'status'}>
      {status.failed ? <p className="text-[var(--status-error-text)]">{t('bots.error')}</p>
        : status.unavailable ? <p className="text-[var(--status-warning-text)]">{t('common.unavailable')}</p>
          : bots ? null : <p className="text-muted-foreground">{t('common.loading')}</p>}
    </div>
    <SortableTabsStrip className="h-7" variant="active-pill" activeId={tab} onSelect={onTab} items={[
      { id: 'bots', label: t('bots.title') }, { id: 'identities', label: t('bots.identities') }, { id: 'items', label: t('bots.items') },
      { id: 'audit', label: t('bots.audit') }, { id: 'rules', label: t('bots.rules') }, { id: 'archive', label: t('bots.archive') },
    ]} />
    {tab === 'bots' ? <div className="space-y-2">
      {bots?.map((bot) => <article key={bot.id} className="oc-tile flex min-w-0 items-center gap-3 rounded-lg p-3">
        <BotAvatar name={bot.name} avatar={bot.avatar} size="md" />
        <div className="min-w-0 flex-1">
          <Button variant="link" size="sm" className="h-auto max-w-full justify-start p-0 text-foreground" title={bot.name} onClick={() => onOpenBot(bot.id)}>
            <span className="truncate oc-ui-start-align" dir="auto">{bot.name}</span>
          </Button>
          <p className="truncate typography-meta text-muted-foreground" dir="auto" title={bot.mission}>{bot.mission}</p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => onEditBot(bot)}>{t('bots.edit')}</Button>
      </article>)}
      {bots?.length === 0 ? <p className="typography-meta text-muted-foreground">{t('bots.empty')}</p> : null}
      {bots && presets.length ? <div className="flex flex-wrap gap-2 pt-2">{presets.map((preset) => {
        const key = presetLabels.get(preset.id);
        const name = key ? t(key) : preset.name;
        return <Button key={preset.id} size="sm" variant="chip" onClick={() => onEditBot(botDefinitionSchema.parse({ ...preset, id: crypto.randomUUID(), name }))}>{name}</Button>;
      })}</div> : null}
    </div> : null}
    {tab === 'identities' ? work.projectId === null ? <NoProject /> : <BotIdentities projectId={work.projectId} /> : null}
    {isBotWorkTab(tab) ? <BotsWork tab={tab} failed={status.workFailed} {...work} /> : null}
  </div>;
}

function BotsWork({ tab, failed, projectId, picker, snapshot, onConfig, onCreate, onOpenItem }: Work & { readonly tab: WorkTab; readonly failed: boolean }) {
  const { t } = useI18n();
  const [configure, setConfigure] = React.useState(false);
  if (projectId === null) return <div className="space-y-4">{picker}<NoProject /></div>;
  const today = new Date().toISOString().slice(0, 10);
  const attention = snapshot?.items.filter((item) => item.state === 'needs-you' || item.state === 'waiting-answer') ?? [];
  const open = (item: BotItem) => onOpenItem(item, false);
  return <div className="space-y-4">
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {picker}
      <p className="min-w-0 typography-meta" role={failed ? 'alert' : 'status'}>
        {failed ? <span className="text-[var(--status-error-text)]">{t('bots.error')}</span>
          : <span className="text-muted-foreground">{snapshot ? t('bots.tokensToday', { count: snapshot.items.reduce((sum, item) => sum + (item.tokens.byDay[today] ?? 0), 0) }) : t('common.loading')}</span>}
      </p>
      <div className="ms-auto flex items-center gap-2">
        {tab === 'items' ? <NewDemandButton disabled={!snapshot?.config.definitions.some((bot) => bot.enabled)} onClick={onCreate} /> : null}
        <Button size="sm" variant="ghost" aria-pressed={configure} onClick={() => setConfigure((value) => !value)} disabled={!snapshot}><Icon name="settings-3" className="size-4" /><span className="sr-only">{t('bots.configure')}</span></Button>
      </div>
    </div>
    {configure && snapshot ? <BotsProjectConfig key={projectId} projectId={projectId} snapshot={snapshot} onSaved={onConfig} /> : null}
    {tab === 'items' && snapshot ? attention.length ? <>
      <SettingsSection title={t('bots.attention')} divider={false}><BotItemList items={attention} onOpen={open} /></SettingsSection>
      <SettingsSection title={t('bots.items')}><BotItemList items={snapshot.items.filter((item) => !attention.includes(item))} onOpen={open} /></SettingsSection>
    </> : <BotItemList items={snapshot.items} onOpen={open} /> : null}
    {tab === 'audit' && snapshot ? <BotItemList items={snapshot.items} onOpen={open} audit /> : null}
    {tab === 'rules' ? <BotPolicy key={projectId} projectId={projectId} /> : null}
    {tab === 'archive' ? <BotArchive key={projectId} projectId={projectId} onOpen={(item) => onOpenItem(item, true)} /> : null}
  </div>;
}

export function BotPage({ bot, picker, work, onBack, onCreate, onRun, onEdit, onOpenItem }: {
  readonly bot: BotDefinition; readonly picker?: React.ReactNode;
  readonly work: { readonly access: BotAccess | undefined; readonly items: readonly BotItem[] | null; readonly canCreate: boolean; readonly failed: boolean } | null;
  readonly onBack: () => void; readonly onCreate: () => void; readonly onRun: () => Promise<void>; readonly onEdit: () => void;
  readonly onOpenItem: (item: BotItem) => void;
}) {
  const { t } = useI18n();
  const running = useBotAction();
  const idle = !bot.enabled || !work?.access;
  return <div className="min-w-0 @container space-y-4">
    <div><Button size="sm" variant="ghost" onClick={onBack}>{t('bots.back')}</Button></div>
    <div className="flex min-w-0 flex-wrap items-center gap-3">
      <BotAvatar name={bot.name} avatar={bot.avatar} size="lg" />
      <div className="min-w-0 flex-1 basis-48 space-y-1">
        <h2 className="break-words typography-ui-header" dir="auto">{bot.name}</h2>
        <p className="whitespace-pre-wrap break-words typography-meta text-muted-foreground" dir="auto">{bot.mission}</p>
      </div>
      <Button size="sm" variant="ghost" onClick={onEdit}>{t('bots.edit')}</Button>
    </div>
    <SettingsSection title={t('bots.botPage.work')} divider={false} contentClassName="space-y-3">
      {work ? <>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {picker}
          <p className="typography-meta text-muted-foreground"><BotAccessLabel access={work.access} /></p>
          <div className="ms-auto flex flex-wrap items-center gap-2">
            <NewDemandButton variant="default" disabled={idle || !work.canCreate} onClick={onCreate} />
            <Button size="sm" variant="outline" disabled={running.busy || idle} onClick={() => void running.run(onRun)}>{t('bots.run')}</Button>
          </div>
        </div>
        <div className="min-h-5 typography-meta text-[var(--status-error-text)]" role="alert">{running.error ?? (work.failed ? t('bots.error') : null)}</div>
        {work.items === null ? work.failed ? null : <p role="status" className="py-4 typography-meta text-muted-foreground">{t('common.loading')}</p>
          : work.items.length ? <BotItemList items={work.items} onOpen={onOpenItem} />
            : <p className="py-4 typography-meta text-muted-foreground" dir="auto">{t('bots.botPage.empty', { name: bot.name })}</p>}
      </> : <NoProject />}
    </SettingsSection>
  </div>;
}

async function saveProjectSettings(projectId: string, settings: Pick<BotsSnapshot['config'], 'concurrency' | 'retentionDays'>) {
  const runtime = getBotsRuntime();
  const response = await runtimeFetch(`/api/projects/${encodeURIComponent(projectId)}/bots/config`, {
    method: 'PUT', signal: runtime.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ config: settings }),
  });
  if (!response.ok) {
    const failure = z.object({ code: z.string().optional() }).safeParse(await response.json().catch(() => null));
    throw new BotsApiError(response.status, failure.success && failure.data.code ? failure.data.code : `http_${response.status}`);
  }
  const result = z.object({ config: botsConfigSchema }).parse(await response.json());
  runtime.signal.throwIfAborted();
  return result;
}

function BotsProjectConfig({ projectId, snapshot, onSaved }: {
  readonly projectId: string; readonly snapshot: BotsSnapshot; readonly onSaved: (config: BotsSnapshot['config']) => void;
}) {
  const { t } = useI18n();
  const [concurrency, setConcurrency] = React.useState(snapshot.config.concurrency);
  const [retentionDays, setRetention] = React.useState(snapshot.config.retentionDays);
  const action = useBotAction();
  return <SettingsSection title={t('bots.configure')} divider={false} contentClassName="space-y-3">
    <SettingsTwoColumn>
      <SettingsStackedField label={t('bots.concurrency')}><NumberInput aria-label={t('bots.concurrency')} value={concurrency} min={1} onValueChange={setConcurrency} /></SettingsStackedField>
      <SettingsStackedField label={t('bots.retention')}><NumberInput aria-label={t('bots.retention')} value={retentionDays} min={0} onValueChange={setRetention} /></SettingsStackedField>
    </SettingsTwoColumn>
    <Button size="sm" disabled={action.busy} onClick={() => void action.run(async () => { const result = await saveProjectSettings(projectId, { concurrency, retentionDays }); if (action.isActive()) onSaved(result.config); })}>{t('settings.common.actions.saveChanges')}</Button>
    <div className="min-h-5 typography-meta text-[var(--status-error-text)]" role="alert">{action.error}</div>
  </SettingsSection>;
}
