import React from 'react';
import { shallow } from 'zustand/shallow';
import { useShallow } from 'zustand/react/shallow';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Icon } from '@/components/icon/Icon';
import { answerBotQuestion, BotsApiError, fetchBotItem, type BotItemDetailRead } from '@/lib/botsApi';
import { botAutomation } from '@/lib/bots/sessionMetadata';
import { useBotsRuntime } from '@/lib/botsRuntime';
import { useI18n } from '@/lib/i18n';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useSessionSelector } from '@/sync/sync-context';
import { useBotAction, useBotResource, useBotsRefresh } from './useBotRequest';

const reportSummary = z.object({ output: z.object({ summary: z.string().min(1).optional(), reason: z.string().min(1).optional() }) });
const reportStage = z.enum(['investigation', 'fixing', 'judge']);

export function BotChatQuestion({ sessionId, directory, readOnly = false }: {
  readonly sessionId: string; readonly directory: string | undefined; readonly readOnly?: boolean;
}) {
  const local = useSessionSelector(sessionId, directory, botAutomation, shallow);
  const listed = useGlobalSessionsStore(useShallow((state) => botAutomation(state.entityById.get(sessionId))));
  const owner = local ?? listed;
  const runtime = useBotsRuntime();
  return owner && 'role' in owner ? <BotQuestionVisit key={`${runtime.generation}:${sessionId}`} sessionId={sessionId} projectId={owner.projectId} itemId={owner.itemId} readOnly={readOnly} /> : null;
}

function BotQuestionVisit({ sessionId, projectId, itemId, readOnly }: {
  readonly sessionId: string; readonly projectId: string; readonly itemId: string; readonly readOnly: boolean;
}) {
  const { t } = useI18n();
  const load = React.useCallback(() => fetchBotItem(projectId, itemId), [projectId, itemId]);
  const read = useBotResource(load);
  useBotsRefresh(projectId, read.refresh);
  const detail = read.data;
  if (!detail && read.error) return <div role="alert" data-bot-coordinator="" className="chat-input-column flex shrink-0 items-center gap-2 pb-2 typography-meta">
    <span>{t('bots.error')}</span>
    <Button type="button" size="sm" variant="outline" onClick={read.refresh}>{t('bots.retry')}</Button>
  </div>;
  if (!detail || detail.item.conversation?.sessionId !== sessionId) return null;
  const latest = Object.entries(detail.reports).reverse().flatMap(([key, value]) => {
    const stage = reportStage.safeParse(key.split(':')[0]).data;
    const output = reportSummary.safeParse(value).data?.output;
    const text = output?.summary ?? output?.reason;
    return stage && text ? [{ stage, text }] : [];
  })[0];
  const waiting = detail.item.state === 'waiting-answer' || detail.item.state === 'needs-you';
  const question = !readOnly && waiting && detail.questionKey && detail.questions?.length
    ? { key: detail.questionKey, questions: detail.questions } : null;
  if (!latest && !question) return null;
  return <div data-bot-coordinator="" className="w-full shrink-0">
    {latest ? <div className="chat-column shrink-0 pb-2">
      <details open className="oc-tile rounded-lg px-3 py-2 typography-meta">
        <summary className="cursor-pointer text-muted-foreground">{t(`bots.${latest.stage}`)}</summary>
        <p className="mt-1 max-h-28 overflow-y-auto whitespace-pre-wrap break-words oc-ui-start-align" dir="auto">{latest.text}</p>
      </details>
    </div> : null}
    {question ? <BotQuestionForm key={question.key}
      projectId={projectId} itemId={itemId} questionKey={question.key} questions={question.questions}
      disabled={read.error} retry={read.refresh} onAnswered={read.replace} /> : null}
  </div>;
}

function BotQuestionForm({ projectId, itemId, questionKey, questions, disabled, retry, onAnswered }: {
  readonly projectId: string; readonly itemId: string; readonly questionKey: string; readonly questions: readonly string[];
  readonly disabled: boolean; readonly retry: () => void; readonly onAnswered: (detail: BotItemDetailRead) => void;
}) {
  const { t } = useI18n();
  const [answer, setAnswer] = React.useState('');
  const titleId = React.useId();
  const action = useBotAction();
  const event = React.useRef<{ readonly text: string; readonly id: string } | null>(null);
  const submit = (submitEvent: React.FormEvent) => {
    submitEvent.preventDefault();
    const text = answer.trim();
    if (disabled || !text) return;
    if (event.current?.text !== text) event.current = { text, id: crypto.randomUUID() };
    const eventId = event.current.id;
    void action.run(async () => {
      try {
        const detail = await answerBotQuestion(projectId, itemId, { text, eventId, questionKey });
        if (action.isActive()) onAnswered(detail);
      } catch (error) {
        if (error instanceof BotsApiError && error.code === 'BOT_QUESTION_CHANGED' && action.isActive()) retry();
        throw error;
      }
    });
  };
  return <div className="chat-input-column relative z-10 shrink-0 pb-2">
    <form data-bot-chat-question="" aria-labelledby={titleId} onSubmit={submit} className="oc-tile space-y-2 rounded-xl p-3">
      <h3 id={titleId} className="flex items-center gap-2 typography-ui-label font-medium">
        <Icon name="question" className="size-4 text-status-warning" />{t('chat.formCard.inputNeeded')}
      </h3>
      <ul className="space-y-1 typography-ui-label">{questions.map((question, index) => (
        <li key={`${index}:${question}`} dir="auto" className="whitespace-pre-wrap break-words oc-ui-start-align">{question}</li>
      ))}</ul>
      <label className="block space-y-1 typography-meta">
        <span>{t('chat.formCard.yourAnswer')}</span>
        <Textarea className="min-h-14" value={answer} onChange={(change) => setAnswer(change.target.value)} disabled={disabled || action.busy} rows={2} />
      </label>
      <div className="flex items-center justify-end gap-2">
        {disabled ? <Button type="button" size="sm" variant="outline" onClick={retry}>{t('bots.retry')}</Button> : null}
        <Button type="submit" size="sm" disabled={disabled || action.busy || !answer.trim()}>{t('chat.formCard.submit')}</Button>
      </div>
      {action.error || disabled ? <p role="alert" className="typography-meta text-[var(--status-error-text)]">{action.error ?? t('bots.error')}</p> : null}
    </form>
  </div>;
}
