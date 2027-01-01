import React from 'react';

import { toast } from '@/components/ui';
import { useLeadDraft, saveDraft, useVisibleDigest } from '@/hooks/useLeadOverview';
import { useI18n } from '@/lib/i18n';
import type { Session } from '@/lib/opencode/model';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { answeredQuestionKey, getLeadDigest, type LeadQuestion, type LeadReply } from '@/lib/sessionLead';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useLeadSessionSelector } from '@/sync/live-session-hooks';
import { dismissLeadSuggestions, sendLeadReply } from '@/sync/session-lead';
import { isDecided, sendsOnLastChoice, type DigestDraft, type QuestionDraft } from './leadDigestDraft';
import { useLeadReplies } from './leadReplies';

type Draft = Pick<DigestDraft, 'answers' | 'suggestions'>;
type SentCard = { item: LeadQuestion; draft: QuestionDraft };

const withEntry = <V,>(map: ReadonlyMap<string, V>, key: string, value: V | undefined): Map<string, V> => {
  const next = new Map(map);
  if (value === undefined) next.delete(key);
  else next.set(key, value);
  return next;
};

const merged = <V,>(left: ReadonlyMap<string, V>, right: ReadonlyMap<string, V>) => (right.size === 0 ? left : new Map([...left, ...right]));

type Digest = ReturnType<typeof getLeadDigest>;
const digestByMetadata = new WeakMap<NonNullable<Session['metadata']>, Digest>();
function digestSelector() {
  let previous: Digest = null;
  return (session: Session | undefined) => {
    const metadata = session?.metadata;
    if (!metadata) return undefined;
    if (!digestByMetadata.has(metadata)) {
      const next = getLeadDigest({ metadata });
      const unchanged = previous && next && previous.updatedAt === next.updatedAt && JSON.stringify(previous) === JSON.stringify(next);
      digestByMetadata.set(metadata, unchanged ? previous : next);
    }
    previous = digestByMetadata.get(metadata) ?? null;
    return previous;
  };
}

export function useDigest(sessionId: string, directory: string, owner: string, active = true) {
  const selectDigest = React.useMemo(digestSelector, []);
  const live = useLeadSessionSelector(active ? sessionId : null, directory, selectDigest);
  const listed = useGlobalSessionsStore((state) => !active || live !== undefined ? undefined : selectDigest(state.entityById.get(sessionId)));
  const resolved = live === undefined ? listed : live;
  const digest = resolved ?? null;
  const replies = useLeadReplies(active ? sessionId : '', directory, digest?.updatedAt ?? Number.POSITIVE_INFINITY);
  const { current, sending, isSending } = useLeadDraft(owner, active ? resolved : undefined);
  const openQuestions = digest?.questions.filter((item) => (
    !current.sentAnswers.has(answeredQuestionKey(item)) && !replies.answered.has(answeredQuestionKey(item)) && !replies.answered.has(item.id) && !replies.answered.has(item.title)
  )) ?? [];
  return useVisibleDigest(active, { digest, current, sending, isSending, replies, openQuestions });
}

export type LeadProps = { sessionId: string; directory: string; owner: string };

export function useLeadAnswers({ sessionId, directory, owner }: LeadProps, state: ReturnType<typeof useDigest>, chat?: { left: ReadonlySet<string> }) {
  const { t } = useI18n();
  const { digest, current, sending, isSending, replies, openQuestions } = state;
  const [sentCards, setSentCards] = React.useState<readonly SentCard[]>([]);
  const draft: Draft = current;
  const setDraft = (next: Draft) => saveDraft(owner, { ...current, ...next }, false);
  const sentSuggestions = merged(replies.suggestions, current.sentSuggestions);

  const suggestions = digest?.suggestions ?? [];
  const openSuggestions = suggestions.filter((item) => !sentSuggestions.has(item));
  const inChat = (next: Draft, key: string) => !chat || (!chat.left.has(key) && isDecided(next.answers.get(key)));
  const replyOf = (next: Draft): LeadReply => ({
    answers: openQuestions.filter((item) => inChat(next, answeredQuestionKey(item))).flatMap((item) => {
      const { id, at, title } = item;
      const entry = next.answers.get(answeredQuestionKey(item));
      const note = entry?.note.trim();
      if (!entry?.pick && !note) return [];
      const answer: LeadReply['answers'][number] = { id, at, question: title };
      if (entry?.pick) answer.answer = entry.pick;
      if (note) answer.note = note;
      return [answer];
    }),
    suggestions: chat ? [] : openSuggestions.flatMap((item) => {
      const accepted = next.suggestions.get(item);
      return accepted === undefined ? [] : [{ item, accepted }];
    }),
  });
  const reply = replyOf(draft);
  const staged = reply.answers.length + reply.suggestions.length;

  const send = (next: Draft) => {
    const toSend = replyOf(next);
    if (isSending() || toSend.answers.length + toSend.suggestions.length === 0) return;
    const answeredCards = openQuestions.filter((item) => toSend.answers.some(({ id }) => id === item.id));
    const answeredKeys = answeredCards.map(answeredQuestionKey);
    const latest = { ...current, ...next };
    saveDraft(owner, latest, true);
    const runtime = getRuntimeKey();
    void sendLeadReply(sessionId, directory, toSend).then(() => {
      saveDraft(owner, {
        ...latest,
        sentAnswers: new Set([...latest.sentAnswers, ...answeredKeys]),
        sentSuggestions: new Map([...latest.sentSuggestions, ...toSend.suggestions.map(({ item, accepted }) => [item, accepted] as const)]),
      }, false);
      setSentCards((latest) => [...latest, ...answeredCards.map((item) => {
        const answer = next.answers.get(answeredQuestionKey(item));
        return { item, draft: { note: answer?.note ?? '', pick: answer?.pick, noteOnly: answer?.pick === undefined } };
      })]);
      const declined = toSend.suggestions.filter((entry) => !entry.accepted).map((entry) => entry.item);
      if (declined.length > 0 && runtime === getRuntimeKey()) {
        void dismissLeadSuggestions(sessionId, directory, declined).catch(() => toast.error(t('chat.leadDigest.dismissFailed')));
      }
    }, () => {
      saveDraft(owner, latest, false);
      toast.error(t('chat.leadDigest.sendFailed'));
    });
  };
  const decide = (next: Draft) => {
    setDraft(next);
    const cards = openQuestions.map(answeredQuestionKey).filter((key) => !chat?.left.has(key));
    if (sendsOnLastChoice(next, cards, chat ? [] : openSuggestions)) send(next);
  };
  const pick = (key: string, option: string) => {
    const previous = draft.answers.get(key);
    decide({ ...draft, answers: withEntry(draft.answers, key, { note: previous?.note ?? '', pick: option }) });
  };
  const drop = (key: string, sendRest: boolean) => {
    const next = { ...draft, answers: withEntry(draft.answers, key, undefined) };
    setDraft(next);
    const rest = openQuestions.map(answeredQuestionKey).filter((other) => other !== key && !chat?.left.has(other));
    if (sendRest && rest.length > 0 && rest.every((other) => isDecided(next.answers.get(other)))) send(next);
  };
  const answerWithNote = (key: string) => {
    const note = draft.answers.get(key)?.note ?? '';
    if (note.trim()) decide({ ...draft, answers: withEntry(draft.answers, key, { note, noteOnly: true }) });
  };
  const reopen = (key: string) => {
    const note = draft.answers.get(key)?.note ?? '';
    setDraft({ ...draft, answers: withEntry(draft.answers, key, { note, noteOpen: note !== '' }) });
  };
  const writeNote = (key: string, change: { note?: string; noteOpen?: boolean }) => setDraft({
    ...draft,
    answers: withEntry(draft.answers, key, { note: '', ...draft.answers.get(key), ...change }),
  });
  const judge = (item: string, accepted: boolean) => decide({
    ...draft,
    suggestions: withEntry(draft.suggestions, item, draft.suggestions.get(item) === accepted ? undefined : accepted),
  });
  return { draft, suggestions, sentSuggestions, sentCards, staged, sending, send: () => send(draft), pick, drop, answerWithNote, reopen, writeNote, judge };
}
