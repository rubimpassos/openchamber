import { z } from 'zod';
import { botMainAllocationSchema } from '../bots/main-sessions.js';
import { botConversationSchema } from '../bots/schema.js';
import { conversationSelectionSchema } from '../bots/conversation-contract.js';
import { registeredTransferDirectorySchema } from './registered-transfer-project.js';
import { isAutoModel } from '../routing/defaults.js';
import { isBotMainMigration } from '../host-install/bot-main-migration.js';
import type { BotMainMigration } from '../host-install/bot-main-migration.js';
import { botDefinitionSchema } from '../bots/config.js';

const id = z.string().min(1).max(256);
export { id as botMainProjectIdSchema };
export const botMainSessionIdSchema = z.string().regex(/^ses_[A-Za-z0-9]{1,128}$/);
const dispatchMessageId = z.string().regex(/^msg_[A-Za-z0-9]{8,64}$/);
const selectionModel = z.object({ providerID: id, modelID: id }).strict();
const selectionChoices = z.object({ model: selectionModel.optional(), agent: id.optional(), variant: id.optional() }).strict();
export const botSessionSelectionSchema = selectionModel.extend({ agent: id, variant: id.optional() }).strict()
  .refine((selection) => !isAutoModel(selection));
const session = botConversationSchema.omit({ directory: true }).strict().extend({ sessionId: botMainSessionIdSchema }).strict();
export const botMainRequestSchema = z.object({ projectId: id, capture: botMainAllocationSchema.extend({
  botId: id, session, selection: conversationSelectionSchema.strict(),
}).strict() }).strict();
export const botMainPurposeSchema = botDefinitionSchema.pick({ name: true, mission: true }).strict();
const preparation = botMainRequestSchema.extend({ purpose: botMainPurposeSchema }).strict();
const address = session.extend({ directory: registeredTransferDirectorySchema }).strict();
export const botMainMigrationSchema = z.custom<BotMainMigration>(isBotMainMigration);
export const botMainDispatchMessageSchema = z.object({
  id: dispatchMessageId,
  text: z.string().min(1).max(200_000),
  description: z.string().max(200_000),
  metadata: z.object({
    source: z.literal('openchamber-session'),
    sessionID: z.string().regex(/^[A-Za-z0-9_-]{4,128}$/),
    state: z.enum(['completed', 'error', 'cancelled']),
    title: z.string().max(200_000).optional(),
  }).strict(),
  delivery: z.literal('steer'),
  resume: z.boolean(),
}).strict();
export const BOT_MAIN_OPERATIONS = {
  'session-select': {
    input: selectionChoices.extend({ projectId: id }).strict(),
    reply: z.object({ projectId: id, selection: botSessionSelectionSchema }).strict(),
  },
  'main-ensure': { input: preparation, reply: address },
  'main-adopt': { input: preparation.extend({
    directoryDigest: z.string().regex(/^[a-f0-9]{64}$/),
    migration: botMainMigrationSchema.optional(),
  }).strict(), reply: address },
  'main-read': { input: botMainRequestSchema, reply: z.object({ session: address, archived: z.boolean() }).strict() },
  'main-sync': { input: preparation, reply: address },
  'main-result-deliver': {
    input: botMainRequestSchema.extend({ message: botMainDispatchMessageSchema }).strict(),
    reply: z.object({ sessionId: botMainSessionIdSchema, messageId: dispatchMessageId }).strict(),
  },
};
export type BotMainRequest = z.output<typeof botMainRequestSchema>;
