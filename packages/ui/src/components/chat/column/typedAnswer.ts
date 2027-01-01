import { create } from 'zustand';

import type { LeadQuestion } from '@/lib/sessionLead';

type QuestionOption = LeadQuestion['options'][number];

export const orderedOptions = ({ options, recommended }: Pick<LeadQuestion, 'options' | 'recommended'>): QuestionOption[] => (
  [...options].sort((left, right) => Number(right.label === recommended) - Number(left.label === recommended))
);

export const optionLetter = (index: number): string => String.fromCharCode(65 + index);

type Reading = { words: string[]; gaps: string[] };

const read = (text: string): Reading => {
  const plain = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const matches = [...plain.matchAll(/[\p{L}\p{N}]+/gu)];
  return {
    words: matches.map(([word]) => word),
    gaps: matches.map((match, index) => plain.slice(match.index + match[0].length, matches[index + 1]?.index)),
  };
};

const startsWith = (words: readonly string[], start: readonly string[]): boolean => (
  start.length > 0 && start.length <= words.length && start.every((word, index) => words[index] === word)
);

const endsClause = ({ words, gaps }: Reading, count: number): boolean => {
  const gap = gaps[count - 1] ?? '';
  return !gap.includes('?') && (count === words.length || /[,.;:!)\n…]|\s[-–—]\s/.test(gap));
};

const only = <T,>(items: readonly T[]): T | undefined => (items.length === 1 ? items[0] : undefined);

const FULL_LABEL_WORDS = 3;

export const matchTypedAnswer = (text: string, question: Pick<LeadQuestion, 'options' | 'recommended'>): string | undefined => {
  const options = orderedOptions(question).map(({ label }) => ({ label, words: read(label).words }));
  const message = read(text);
  const { words } = message;
  if (words.length === 0) return undefined;
  const named = options.filter((option) => startsWith(words, option.words)
    && (endsClause(message, option.words.length) || option.words.length >= FULL_LABEL_WORDS && !message.gaps[option.words.length - 1]?.includes('?')));
  if (named.length > 0) return named.reduce((longest, option) => (option.words.length > longest.words.length ? option : longest)).label;
  const single = only(words);
  const byLetter = single === undefined ? -1 : options.findIndex((_, index) => single === optionLetter(index).toLowerCase());
  if (byLetter >= 0 && endsClause(message, 1)) return options[byLetter].label;
  const clauseEnd = words.findIndex((_, index) => index === words.length - 1 || /[,.;:!?)\n…]|\s[-–—]\s/.test(message.gaps[index]));
  const clause = words.slice(0, clauseEnd + 1);
  const listMarker = clause.length === 1 && words.length > 1 && /^(?:\d+|[a-z])$/.test(clause[0]);
  if (listMarker || !endsClause(message, clause.length)) return undefined;
  const shortened = options.filter((option) => startsWith(option.words, clause));
  if (shortened.length > 0) return only(shortened)?.label;
  const numbered = options.some((option) => /^\d/.test(option.words[0] ?? ''));
  return single && !numbered && /^\d+$/.test(single) ? options[Number(single) - 1]?.label : undefined;
};

type Typed = { item: LeadQuestion; option: string };
type ChatQuestions = { closed: ReadonlySet<string>; typed: Typed | null };

const EMPTY: ChatQuestions = { closed: new Set(), typed: null };
const useChatQuestionsStore = create<ReadonlyMap<string, ChatQuestions>>(() => new Map());

export const useChatQuestions = (owner: string): ChatQuestions => useChatQuestionsStore((state) => state.get(owner) ?? EMPTY);

const change = (owner: string, next: (current: ChatQuestions) => ChatQuestions): void => {
  const state = useChatQuestionsStore.getState();
  useChatQuestionsStore.setState(new Map(state).set(owner, next(state.get(owner) ?? EMPTY)), true);
};

export const closeChatQuestion = (owner: string, key: string): void => (
  change(owner, (current) => ({ ...current, closed: new Set([...current.closed, key]) }))
);

export const setTypedAnswer = (owner: string, typed: Typed | null): void => change(owner, (current) => ({ ...current, typed }));
