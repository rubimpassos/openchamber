import { Button } from '@/components/ui/button';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { BotAccessLabel } from './BotProjectsFields';
import { useBotAction } from './useBotRequest';
import type { BotSetupReview as Review } from '@/lib/bots/setup';

const IDENTITY_KEYS = {
  'github-account': 'bots.githubAccount', 'github-app': 'bots.githubApp',
  'jira-account': 'bots.jiraAccount', 'jira-service': 'bots.jiraService', 'jira-oauth': 'bots.jiraOAuth',
  'discord-app': 'bots.discordApp',
} satisfies Record<Review['proposal']['identities'][number]['kind'], I18nKey>;
export type BotSetupReviewProps = {
  readonly review: Review;
  readonly onCreate: () => Promise<void>;
  readonly onClose: () => void;
};
export function BotSetupReview({ review, onCreate, onClose }: BotSetupReviewProps) {
  const { t } = useI18n();
  const action = useBotAction();
  return <div className="space-y-4">
    <dl className="space-y-3 typography-meta">
      <div><dt className="text-muted-foreground">{t('bots.name')}</dt><dd dir="auto" className="oc-ui-start-align break-words">{review.definition.name}</dd></div>
      <div><dt className="text-muted-foreground">{t('bots.mission')}</dt><dd dir="auto" className="oc-ui-start-align whitespace-pre-wrap break-words">{review.definition.mission}</dd></div>
      <div><dt className="text-muted-foreground">{t('bots.config.projects.title')}</dt>
        {review.proposal.projects.map((project) => <dd key={project.id} className="break-words">
          <bdi>{project.label}</bdi> · <BotAccessLabel access={project.access} />
          <bdi className="block font-mono text-muted-foreground" dir="ltr">{project.path}</bdi>
        </dd>)}</div>
      <div><dt className="text-muted-foreground">{t('bots.identities')}</dt>
        {review.proposal.identities.length ? review.proposal.identities.map((identity) => <dd key={identity.id} className="break-words">
          <bdi>{identity.label}</bdi> · {t(IDENTITY_KEYS[identity.kind])}
          <span className="block text-muted-foreground" dir="ltr">{identity.id} · {identity.revision}</span>
        </dd>) : <dd>{t('bots.none')}</dd>}</div>
      <div><dt className="text-muted-foreground">{t('bots.schedule')}</dt><dd>{t('bots.manual')}</dd></div>
    </dl>
    <p className="typography-meta text-muted-foreground">{t('bots.setup.manual')}</p>
    <div className="min-h-5 typography-meta" role={action.error ? 'alert' : 'status'}>
      {action.error ? <span className="text-[var(--status-error-text)]">{action.error}</span> : null}
    </div>
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="ghost" size="sm" onClick={onClose} disabled={action.busy}>{t('settings.common.actions.cancel')}</Button>
      <Button size="sm" disabled={action.busy} onClick={() => void action.run(onCreate)}>{t('bots.setup.create')}</Button>
    </div>
  </div>;
}
