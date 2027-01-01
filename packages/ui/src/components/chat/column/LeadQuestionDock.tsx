import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { toast } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { useLeadView } from '@/hooks/useLeadView';
import { useTypedMessage } from '@/hooks/useTypedMessage';
import { useI18n } from '@/lib/i18n';
import { answeredQuestionKey, type LeadQuestion } from '@/lib/sessionLead';
import { cn } from '@/lib/utils';
import { markLeadQuestion } from '@/sync/session-lead';
import { ComposerFloatingPanel } from '../composer/ui/ComposerFloatingPanel';
import { useOpenChildSession } from '../work-status/useOpenChildSession';
import { isDecided } from './leadDigestDraft';
import { useLeadChildren } from './leadTracks';
import { closeChatQuestion, matchTypedAnswer, optionLetter, orderedOptions, setTypedAnswer, useChatQuestions } from './typedAnswer';
import { useDigest, useLeadAnswers, type LeadProps } from './useLeadAnswers';

const IconAction: React.FC<{ icon: 'arrow-left-s' | 'arrow-right-s' | 'close'; label: string; onClick: () => void }> = ({ icon, label, onClick }) => (
  <Button type="button" variant="ghost" size="icon" className="size-6 shrink-0 text-muted-foreground" aria-label={label} title={label} onClick={onClick}>
    <Icon name={icon} className="size-4" />
  </Button>
);

const QuestionOptions: React.FC<{ item: LeadQuestion; picked: string | undefined; disabled: boolean; onPick: (option: string) => void }> = ({ item, picked, disabled, onPick }) => {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-0.5 px-1 pb-1">
      {orderedOptions(item).map((option, index) => {
        const selected = option.label === picked;
        return (
          <button
            key={option.label}
            type="button"
            aria-pressed={selected}
            disabled={disabled}
            onClick={() => onPick(option.label)}
            className={cn(
              'flex w-full min-w-0 items-start gap-2.5 rounded-lg p-1.5 text-start transition-colors disabled:opacity-60 pointer-coarse:min-h-11',
              selected ? 'bg-interactive-active' : 'hover:bg-interactive-hover',
            )}
          >
            <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-md bg-interactive-active typography-meta text-foreground">{optionLetter(index)}</span>
            <span className="min-w-0 flex-1 py-0.5 typography-ui-label text-foreground [overflow-wrap:anywhere]">
              <bdi>{option.label}</bdi>
              {option.label === item.recommended ? <span className="text-muted-foreground">{` · ${t('chat.leadDigest.recommended')}`}</span> : null}
              {option.effect ? <bdi className="block typography-meta text-muted-foreground">{option.effect}</bdi> : null}
            </span>
            {selected ? <Icon name="check" className="mt-1 size-4 shrink-0 text-muted-foreground" /> : null}
          </button>
        );
      })}
    </div>
  );
};

function LeadQuestions({ hidden, ...lead }: LeadProps & { hidden: boolean }) {
  const { t } = useI18n();
  const { sessionId, directory, owner } = lead;
  const state = useDigest(sessionId, directory, owner);
  const { closed, typed } = useChatQuestions(owner);
  const openChild = useOpenChildSession(directory);
  const typedKey = typed ? answeredQuestionKey(typed.item) : null;
  const left = React.useMemo(() => (typedKey ? new Set([...closed, typedKey]) : closed), [closed, typedKey]);
  const answers = useLeadAnswers(lead, state, { left });
  const cards = state.openQuestions.filter((item) => !left.has(answeredQuestionKey(item)));
  const [shownKey, setShownKey] = React.useState<string | null>(null);
  const undecided = cards.findIndex((item) => !isDecided(answers.draft.answers.get(answeredQuestionKey(item))));
  const chosen = cards.findIndex((item) => answeredQuestionKey(item) === shownKey);
  const index = chosen >= 0 ? chosen : Math.max(0, undecided);
  const item = cards[index];
  const children = useLeadChildren(item?.sessionId ? [item.sessionId] : []);
  const source = item?.sessionId ? children.get(item.sessionId)?.session : undefined;

  const close = (question: LeadQuestion, sendRest: boolean) => {
    const key = answeredQuestionKey(question);
    closeChatQuestion(owner, key);
    answers.drop(key, sendRest);
  };
  const mark = (question: LeadQuestion, option: string | null) => {
    setTypedAnswer(owner, option === null ? null : { item: question, option });
    void markLeadQuestion(sessionId, directory, answeredQuestionKey(question), option !== null).catch(() => {
      setTypedAnswer(owner, null);
      toast.error(t('chat.leadDigest.sendFailed'));
    });
  };
  useTypedMessage(sessionId, directory, !hidden, (text) => {
    if (typed) setTypedAnswer(owner, null);
    if (answers.sending || !item) return;
    const ordered = [item, ...cards.filter((candidate) => candidate !== item)];
    for (const question of ordered) {
      const option = matchTypedAnswer(text, question);
      if (option) {
        mark(question, option);
        answers.drop(answeredQuestionKey(question), true);
        return;
      }
    }
    close(item, false);
  });

  if (hidden || (!item && !typed)) return null;
  const step = (offset: number) => setShownKey(answeredQuestionKey(cards[(index + offset + cards.length) % cards.length]));
  const key = item ? answeredQuestionKey(item) : null;
  return (
    <ComposerFloatingPanel
      surface="card"
      role="region"
      ariaLabel={item?.title ?? typed?.item.title}
      header={(
        <div className="flex min-w-0 flex-1 flex-col gap-1 py-1" data-lead-question-dock="">
          {typed ? (
            <div className="flex min-w-0 items-center gap-1.5 typography-meta text-muted-foreground" data-lead-typed-answer="">
              <Icon name="check" className="size-3.5 shrink-0" />
              <span dir="auto" className="min-w-0 flex-1 truncate">{t('chat.leadQuestion.understoodAs', { option: typed.option })}</span>
              <Button type="button" variant="link" size="xs" className="shrink-0" onClick={() => mark(typed.item, null)}>{t('chat.leadQuestion.undo')}</Button>
              {item ? null : <IconAction icon="close" label={t('chat.leadQuestion.close')} onClick={() => setTypedAnswer(owner, null)} />}
            </div>
          ) : null}
          {item && key ? (
            <div className="flex min-w-0 items-start gap-1">
              <div className="min-w-0 flex-1">
                {source ? (
                  <button type="button" className="flex max-w-full items-center gap-1 typography-meta text-muted-foreground hover:text-foreground"
                    onClick={() => openChild(source.id, source.title, source.directory)}>
                    <Icon name="chat-3" className="size-3.5 shrink-0" />
                    <bdi className="truncate">{source.title}</bdi>
                  </button>
                ) : null}
                <p dir="auto" className="m-0 typography-ui-label text-foreground oc-ui-start-align [overflow-wrap:anywhere]">{item.question || item.title}</p>
              </div>
              {cards.length > 1 ? (
                <>
                  <IconAction icon="arrow-left-s" label={t('chat.leadQuestion.previous')} onClick={() => step(-1)} />
                  <span className="shrink-0 py-0.5 typography-meta tabular-nums text-muted-foreground">{`${index + 1}/${cards.length}`}</span>
                  <IconAction icon="arrow-right-s" label={t('chat.leadQuestion.next')} onClick={() => step(1)} />
                </>
              ) : null}
              <IconAction icon="close" label={t('chat.leadQuestion.close')} onClick={() => close(item, true)} />
            </div>
          ) : null}
        </div>
      )}
    >
      {item && key ? (
        <QuestionOptions
          item={item}
          picked={answers.draft.answers.get(key)?.pick}
          disabled={answers.sending}
          onPick={(option) => {
            setShownKey(null);
            answers.pick(key, option);
          }}
        />
      ) : null}
    </ComposerFloatingPanel>
  );
}

export function LeadQuestionDock({ sessionId, directory, hidden }: { sessionId: string | null; directory: string | undefined; hidden: boolean }) {
  const { key } = useLeadView(sessionId, directory);
  return key && sessionId && directory
    ? <LeadQuestions key={key} owner={key} sessionId={sessionId} directory={directory} hidden={hidden} />
    : null;
}
