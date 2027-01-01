import { z } from 'zod';
import { readContextPart } from './messages/contextParts';
import { parseMetadata } from './metadataParse';
import type { Message, Metadata, Part, ToolPart } from './opencode/model';
import { readPromptOrigin } from './opencode/prompt-origin';
import { readSessionNotice } from './opencode/session-notices';
import { isShownInPlace, renderedPage } from './opencode/tools';
import { scriptCards } from './opencode/script-cards';
import { UI_BLOCK_ANSWER_METADATA_KEY, uiBlockAnswerRecord } from './uiBlockReply';

const wakes = new Set([
  'openchamber-session', 'openchamber-workflow', 'openchamber-wait', 'openchamber-pr-watch',
  'openchamber-watch', 'openchamber-pool', 'openchamber-strategy', 'openchamber-share-answer', 'openchamber-lead-handover',
  'openchamber-publish-reminder',
  'shell', 'subagent', 'codemode',
]);

const scheduleSchema = z.object({ id: z.string().trim().min(1) });

export function leadInput(message: Message): 'human' | 'background' | undefined {
  if (message.role === 'user') {
    const schedule = message.metadata?.schedule;
    const scheduled = schedule && scheduleSchema.safeParse(schedule).success;
    return scheduled || readPromptOrigin(message) ? 'background' : 'human';
  }
  if (message.role !== 'synthetic') return;
  const source = message.metadata?.source;
  if (typeof source === 'string' && wakes.has(source)) return 'background';
  const answer = message.metadata?.[UI_BLOCK_ANSWER_METADATA_KEY];
  if (answer && parseMetadata(uiBlockAnswerRecord, answer).success) return 'human';
  if (message.metadata?.openchamberLeadAnswer || source === 'openchamber-page-answer') {
    const notice = readSessionNotice(message);
    if (notice?.kind === 'lead-answer' || (notice?.kind === 'page-answer' && notice.outcome !== 'ui-not-drawn')) return 'human';
  }
}

export function createLeadRun() {
  let answering = false;
  let background = false;
  return (message: Message, input: ReturnType<typeof leadInput>) => {
    if (message.role === 'user' || message.role === 'synthetic') {
      if (message.pending) return background;
      if (input === 'human') {
        answering = true;
        background = false;
      } else if (input === 'background' && !answering) {
        background = true;
      }
    } else if (message.role === 'assistant') {
      answering = !background && !(message.finish === 'stop' || message.finish === 'error' || message.error || message.closedLocally);
    } else if (message.role === 'idle') {
      answering = false;
    }
    return background;
  };
}

const publicationSchema = z.object({ openchamber: z.object({ leadPublished: z.record(z.string(), z.unknown()) }) });
export const leadPublications = (metadata?: Metadata) =>
  parseMetadata(publicationSchema, metadata).data?.openchamber.leadPublished;

export function nextLeadTurnAt(messages: readonly Message[], from: number, published: ReturnType<typeof leadPublications>, partsOf: (id: string) => readonly Part[] | undefined): number {
  const observe = createLeadRun();
  for (const message of messages) {
    const input = leadInput(message);
    const background = observe(message, input);
    if (message.time.created <= from) continue;
    if (input === 'human') return message.time.created;
    if (background && message.role === 'assistant' && (published?.[message.id] === true || partsOf(message.id)?.some(hasLeadChatCard))) return message.time.created;
  }
  return Number.POSITIVE_INFINITY;
}

type Entry = { info: Message; parts: Part[] };
type Stream = { record: Entry; index: number; count: number; background: boolean; full: boolean; main?: boolean };
const boundaries = new WeakSet<Message>();
const replyBoundaries = new WeakMap<Entry, Entry>();
type Blocks = (text: string) => string;
const publications = new WeakMap<Entry, { full: boolean; blocks?: Blocks; entries: Entry[] }>();
const projected = new WeakSet<Message>();
export const isLeadProjection = (info: Message) => projected.has(info);
const directPages = new WeakMap<Entry, Entry>();
const pageOwners = new WeakSet<Message>();
export const keepsLeadPages = (info: Message) => projected.has(info) || pageOwners.has(info);

function directEntry(record: Entry): Entry {
  const cached = directPages.get(record);
  if (cached) return cached;
  const hasPage = record.parts.some((part) => part.type === 'tool' &&
    (renderedPage(part.tool, part.state) || scriptCards(part).some((card) => card.tool === 'openchamber_render')));
  const entry = hasPage ? { ...record, info: { ...record.info } } : record;
  if (hasPage) pageOwners.add(entry.info);
  directPages.set(record, entry);
  return entry;
}
export const isLeadBoundary = (info: Message) => boundaries.has(info);

function replyBoundary(record: Entry): Entry {
  const cached = replyBoundaries.get(record);
  if (cached) return cached;
  const entry = { info: { ...record.info }, parts: [] };
  boundaries.add(entry.info);
  replyBoundaries.set(record, entry);
  return entry;
}

export const mayHaveReplyBlock = (part: Part) => part.type === 'text' && (part.text.includes('openui') || /root[ \t]*=[ \t]*Stack[ \t]*\(/.test(part.text));

export const isLeadChatCard = (part: ToolPart) =>
  (part.tool === 'openchamber_render' || part.tool === 'openchamber_secret') && isShownInPlace(part.tool, part.state);

function publication(record: Entry, full: boolean, blocks?: Blocks): Entry[] {
  const cached = publications.get(record);
  if (cached && cached.full === full && cached.blocks === blocks) return cached.entries;
  const parts: Part[] = [];
  for (const part of record.parts) {
    if (part.type === 'tool' && isLeadChatCard(part)) parts.push(part);
    if (part.type === 'tool' && part.tool === 'execute') {
      parts.push(...scriptCards(part).filter(isLeadChatCard));
    }
    if (part.type !== 'text') continue;
    if (full) parts.push(part);
    else if (blocks && mayHaveReplyBlock(part)) {
      const text = blocks(part.text);
      if (text) parts.push({ ...part, text });
    }
  }
  if (!parts.length || record.info.role !== 'assistant') {
    publications.set(record, { full, blocks, entries: [] });
    return [];
  }
  const info = { ...record.info };
  if (!full) {
    delete info.error;
    delete info.retry;
    delete info.closedLocally;
    delete info.snapshot;
    if (info.finish === 'error') delete info.finish;
  }
  projected.add(info);
  const boundary: Message = {
    id: `published:${info.id}`, role: 'synthetic', sessionID: info.sessionID, time: info.time, text: '',
  };
  boundaries.add(boundary);
  const entries = [{ info: boundary, parts: [] }, { info, parts }];
  publications.set(record, { full, blocks, entries });
  return entries;
}

export function leadConversation(records: Entry[], published?: ReturnType<typeof leadPublications>, blocks?: Blocks, streamingId?: string | null) {
  const observe = createLeadRun();
  let background = false;
  let hasHuman = false;
  let context: Entry[] = [];
  const messages: Entry[] = [];
  let stream: Stream | undefined;
  for (const record of records) {
    const message = record.info;
    const input = leadInput(message);
    background = observe(message, input);
    if (input === 'human') {
      if (message.role === 'user') messages.push(...context);
      context = [];
      messages.push(message.role === 'synthetic' && message.metadata?.[UI_BLOCK_ANSWER_METADATA_KEY] ? replyBoundary(record) : record);
      hasHuman = true;
    } else if (input === 'background') {
      context = [];
      if (readPromptOrigin(message)) messages.push(record);
    } else if (message.role === 'compaction') {
      messages.push(record);
    } else if (message.role === 'assistant' || message.role === 'idle') {
      const index = messages.length;
      const full = message.role === 'assistant' && published?.[message.id] === true && message.finish === 'stop'
          && message.time.completed !== undefined && !message.error && !message.closedLocally;
      if (!background) messages.push(directEntry(record));
      else if (message.role === 'assistant') messages.push(...publication(record, full, blocks));
      if (message.role === 'assistant' && message.id === streamingId) {
        stream = { record, index, count: messages.length - index, background, full };
      }
    } else if (message.role === 'synthetic' && readContextPart({ type: 'text', metadata: message.metadata })) {
      context.push(record);
    }
  }
  return { messages, hasHuman, background, stream };
}

const hasLeadChatCard = (part: Part): boolean => part.type === 'tool' && (isLeadChatCard(part) || scriptCards(part).some(isLeadChatCard));

const threadEntries = new WeakSet<Message>();
export const isThreadProjection = (info: Message) => threadEntries.has(info);
export const threadKeepsPart = (part: Part): boolean => (part.type === 'tool'
  ? hasLeadChatCard(part)
  : part.type === 'file' || (part.type === 'text' && part.text.trim() !== ''));

const mainEntries = new WeakMap<Entry, Entry | null>();

function mainEntry(record: Entry): Entry | null {
  const cached = mainEntries.get(record);
  if (cached !== undefined) return cached;
  const parts = record.parts.flatMap((part): Part[] => {
    if (!threadKeepsPart(part)) return [];
    return part.type === 'tool' && !isLeadChatCard(part) ? scriptCards(part).filter(isLeadChatCard) : [part];
  });
  const entry = parts.length > 0 ? { info: { ...record.info }, parts } : record.info.role === 'assistant' && record.info.error ? record : null;
  if (entry && entry !== record) {
    projected.add(entry.info);
    threadEntries.add(entry.info);
  }
  mainEntries.set(record, entry);
  return entry;
}

const keepsCards = (entry: Entry) => entry.parts.some((part) => part.type === 'tool');

export function threadConversation(records: Entry[], streamingId?: string | null): ReturnType<typeof leadConversation> {
  const messages: Entry[] = [];
  let latest: Entry | null = null;
  let stream: Stream | undefined;
  const settle = () => {
    if (latest) messages.push(latest);
    latest = null;
  };
  for (const record of records) {
    const message = record.info;
    if (message.role === 'assistant') {
      if (latest && keepsCards(latest)) settle();
      latest = mainEntry(record) ?? latest;
      if (message.id === streamingId) {
        stream = { record, index: messages.length, count: latest ? 1 : 0, background: true, full: true, main: true };
      }
    } else {
      settle();
      if (message.role !== 'synthetic' || leadInput(message) !== 'background') messages.push(record);
    }
  }
  settle();
  return { messages, hasHuman: true, background: false, stream };
}

export function withLeadStream(base: ReturnType<typeof leadConversation>, parts: Part[], blocks?: Blocks) {
  const slot = base.stream;
  if (!slot || (slot.record.parts === parts && !blocks)) return base;
  const record = { ...slot.record, parts };
  if (slot.main) {
    const entry = mainEntry(record);
    if (!entry) return base;
    const messages = base.messages.slice();
    messages.splice(slot.index, slot.count, entry);
    return { ...base, messages };
  }
  const entries = slot.background ? publication(record, slot.full, blocks) : [directEntry(record)];
  if (!entries.length && !slot.count) return base;
  const messages = base.messages.slice();
  messages.splice(slot.index, slot.count, ...entries);
  return { ...base, messages };
}
