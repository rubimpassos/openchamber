import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { isSessionNotFoundError, type SessionSwitchModelInput } from '@opencode/client';
import { createBotAdapterState } from './adapter-state.js';
import { botConversationSchema } from './schema.js';
import { conversationSelectionSchema } from './conversation-contract.js';
import { BotServiceError } from './services/contracts.js';
import { unwrapOpenCodeResponse } from '../opencode/response-envelope.js';
import { botNoticeIds } from '../message-queue/bot-notice.js';
import type { SessionClient } from '../openchamber-sessions/opencode-client-contract.js';
import type { createSessionKnowledgeRuntime } from '../session-knowledge/runtime.js';
import type { BotPurpose } from '../session-knowledge/contracts.js';

const text = z.string().min(1).max(100_000);
const captureSchema = z.object({ botId: text, session: botConversationSchema, selection: conversationSelectionSchema, title: text }).strict();
export const botMainAllocationSchema = captureSchema.extend({ session: botConversationSchema.omit({ directory: true }).strict() }).strict();
export type BotMainAllocation = z.output<typeof botMainAllocationSchema>;
export const botLocalMainRecordSchema = z.object({ capture: captureSchema, state: z.enum(['allocating', 'ready']) }).strict();
const infoSchema = z.object({
  id: z.string(), parentID: z.string().nullish(), location: z.object({ directory: z.string() }),
  time: z.object({ archived: z.number().nullish() }).optional(),
  metadata: z.object({ openchamber: z.object({ lead: z.object({ at: z.number() }),
    automation: z.object({ source: z.literal('bot'), role: z.literal('main'), botId: z.string() }) }) }),
});
export type BotMainSession = z.output<typeof botConversationSchema>;

const permissions = [
  { action: '*', resource: '*', effect: 'deny' },
  { action: 'question', resource: '*', effect: 'allow' },
  { action: 'openchamber', resource: '*', effect: 'allow' },
  { action: 'openchamber_render', resource: '*', effect: 'allow' },
  { action: 'openchamber_bot', resource: '*', effect: 'allow' },
] as const;

type Options = {
  readonly dataDir: string;
  readonly chatsDir?: string;
  readonly clientFor: (directory: string) => { readonly session: Pick<SessionClient['session'], 'create' | 'get' | 'update' | 'synthetic'> };
  readonly knowledge: Pick<ReturnType<typeof createSessionKnowledgeRuntime>, 'sync'>;
  readonly now?: () => number;
};

export function allocateBotMainSession(botId: string, prepared: Pick<BotMainAllocation, 'selection' | 'title'>, createdAt: number): BotMainAllocation {
  return botMainAllocationSchema.parse({ botId, ...prepared, session: { createdAt,
    sessionId: `ses_${createHash('sha256').update(JSON.stringify(['bot-main', botId, createdAt])).digest('hex').slice(0, 32)}` } });
}

export function createBotMainSessionExecution({ dataDir, chatsDir, clientFor, knowledge }: Omit<Options, 'now'>) {
  const locate = (allocation: BotMainAllocation) => captureSchema.parse({ ...allocation, session: { ...allocation.session,
    directory: path.join(chatsDir ? path.join(chatsDir, 'bots') : path.join(dataDir, 'bots', 'home'),
      createHash('sha256').update(allocation.botId).digest('hex').slice(0, 32)) } });
  const refuse = (code: string): never => { throw new BotServiceError(code, 'The bot main chat could not be verified.'); };
  const inspect = async (capture: BotMainAllocation, directory: string, signal?: AbortSignal) => {
    const info = infoSchema.parse(unwrapOpenCodeResponse(await clientFor(directory).session.get(
      { sessionID: capture.session.sessionId }, signal ? { signal } : {})));
    if (info.parentID || info.id !== capture.session.sessionId
      || info.metadata.openchamber.automation.botId !== capture.botId || info.metadata.openchamber.lead.at !== capture.session.createdAt) refuse('BOT_MAIN_SESSION_MISMATCH');
    return { archived: Boolean(info.time?.archived), directory: info.location.directory };
  };
  const verify = async (capture: z.output<typeof captureSchema>, signal?: AbortSignal) => {
    const info = await inspect(capture, capture.session.directory, signal);
    if (info.directory !== capture.session.directory) refuse('BOT_MAIN_SESSION_MISMATCH');
    return { archived: info.archived };
  };
  return {
    locate, verify, inspect,
    create: async (capture: z.output<typeof captureSchema>) => {
      const { selection, session, botId } = capture;
      let model: SessionSwitchModelInput['model'] = { providerID: selection.providerID, id: selection.modelID };
      if (selection.variant) model = { ...model, variant: selection.variant };
      await fs.mkdir(session.directory, { recursive: true, mode: 0o700 });
      await clientFor(session.directory).session.create({ id: session.sessionId, title: capture.title, location: { directory: session.directory },
        agent: selection.agent, model, permissions: [...permissions],
        metadata: { openchamber: { lead: { at: session.createdAt }, automation: { source: 'bot', role: 'main', botId, notify: 'attention' } } } });
    },
    sync: async (capture: z.output<typeof captureSchema>, purpose?: Omit<BotPurpose, 'role'>) => {
      await clientFor(capture.session.directory).session.update({ sessionID: capture.session.sessionId, permissions: [...permissions] });
      if (await knowledge.sync(capture.session.sessionId, capture.session.directory, {
        includeMemorySaveRule: false, ...(purpose ? { botPurpose: { ...purpose, role: 'main' } } : {}),
      }) !== true) {
        throw new BotServiceError('BOT_MAIN_KNOWLEDGE_UNAVAILABLE', 'The bot main chat knowledge could not be synchronized.', 'needs-you', 503);
      }
    },
  };
}

export function createBotMainSessions({ dataDir, chatsDir, clientFor, knowledge, now = Date.now }: Options) {
  const records = createBotAdapterState({ dataDir, name: 'main-sessions', schema: botLocalMainRecordSchema });
  let location: Pick<Options, 'dataDir' | 'chatsDir'> = { dataDir };
  if (chatsDir) location = { ...location, chatsDir };
  const execution = createBotMainSessionExecution({ ...location, clientFor, knowledge });
  const allocate = async (botId: string, prepare: () => Promise<{ readonly selection: z.input<typeof conversationSelectionSchema>; readonly title: string }>) => {
    const { selection, title } = await prepare();
    const capture = execution.locate(allocateBotMainSession(botId, { selection, title }, now()));
    await records.write({ botId }, { capture, state: 'allocating' });
    return capture;
  };
  const ensure = (botId: string, prepare: () => Promise<{ readonly selection: z.input<typeof conversationSelectionSchema>; readonly title: string }>) => records.own({ botId }, async () => {
    const previous = await records.read({ botId });
    let capture = previous?.capture ?? await allocate(botId, prepare);
    let state = previous?.state ?? 'allocating';
    await fs.mkdir(capture.session.directory, { recursive: true, mode: 0o700 });
    let create = !previous;
    if (previous) {
      let gone = false;
      let archived = false;
      try { archived = (await execution.verify(capture)).archived; gone = archived; }
      catch (failure) {
        if (!isSessionNotFoundError(failure) || failure.sessionID !== capture.session.sessionId) throw failure;
        gone = true;
      }
      if (archived || gone && previous.state === 'ready') {
        capture = await allocate(botId, prepare);
        state = 'allocating';
      }
      create = gone;
    }
    if (create) await execution.create(capture);
    await execution.verify(capture);
    await execution.sync(capture);
    if (state !== 'ready') await records.write({ botId }, { capture, state: 'ready' });
    return capture.session;
  });
  const read = async (botId: string) => {
    const record = await records.read({ botId });
    return record?.state === 'ready' ? record.capture.session : null;
  };
  return {
    ensure, read,
    botFor: async (sessionId: string) => (await records.list()).find((record) => record.capture.session.sessionId === sessionId)?.capture.botId ?? null,
    notice: async (botId: string, notice: { readonly projectId: string; readonly itemId: string; readonly eventId: string; readonly text: string }) => {
      const record = await records.read({ botId });
      if (record?.state !== 'ready') return;
      const { session } = record.capture;
      const metadata = { source: 'openchamber-notice', kind: 'bot', projectId: notice.projectId, itemId: notice.itemId, eventId: notice.eventId } as const;
      try {
        await clientFor(session.directory).session.synthetic({ sessionID: session.sessionId,
          id: botNoticeIds({ projectId: 'bot-main', itemId: botId, eventId: notice.eventId }).messageId,
          text: notice.text, metadata, resume: false });
      } catch (failure) {
        if (z.object({ status: z.literal(409) }).safeParse(failure).success) return;
        throw failure;
      }
    },
  };
}
