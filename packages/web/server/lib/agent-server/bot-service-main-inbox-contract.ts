import { z } from 'zod';
import { createBotIsolatedInboxSchemas } from '../bots/isolated-tools.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { botMainRequestSchema, botMainProjectIdSchema, botMainSessionIdSchema } from './bot-service-main-contract.js';
import { registeredTransferDirectorySchema } from './registered-transfer-project.js';

const text = z.string().min(1).max(200);
const body = z.string().min(1).max(100_000);
export const botMainCreateCallerSchema = z.object({
  sessionId: botMainSessionIdSchema, callId: text,
}).strict();
export const botMainCreateParametersSchema = z.object({
  action: z.literal('session.create').optional(), projectId: botMainProjectIdSchema,
  prompt: body.refine((value) => value.trim().length > 0), title: z.string().min(1).max(500).optional(),
  model: text.optional(), agent: text.optional(), variant: text.optional(),
  ownWork: z.literal(false).optional(), returnResult: z.literal(true).optional(),
}).strict();
export const botMainCreateRequestSchema = botMainCreateCallerSchema.extend({
  main: botMainRequestSchema, parameters: botMainCreateParametersSchema,
}).strict().refine((request) => request.sessionId === request.main.capture.session.sessionId);
export const botMainCreateInboxSchemas = createBotIsolatedInboxSchemas(botMainCreateRequestSchema);
const matchesIdentity = (entry: { readonly id: string; readonly request: z.output<typeof botMainCreateRequestSchema> }) =>
  entry.id === digestMutationInput({ sessionId: entry.request.sessionId, callId: entry.request.callId });
export const botMainCreatePageSchema = botMainCreateInboxSchemas.pageSchema.refine((page) =>
  page.requests.every(matchesIdentity) && new Set(page.requests.map(({ id }) => id)).size === page.requests.length);
export const botMainCreateResultSchema = z.object({
  sessionId: botMainSessionIdSchema,
  directory: registeredTransferDirectorySchema,
  projectId: botMainProjectIdSchema.optional(), title: z.string().max(500).optional(),
  model: z.object({ providerID: text, modelID: text }).strict().optional(),
  agent: text.optional(), variant: text.optional(), promptDispatched: z.boolean(), dispatchedAsCommand: z.boolean(),
  promptError: body.optional(), goalEnabled: z.boolean().optional(), goalTokenBudget: z.number().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  resultDelivery: z.discriminatedUnion('status', [
    z.object({ status: z.literal('pending'), note: body }).strict(),
    z.object({ status: z.literal('not-scheduled'), reason: body }).strict(),
  ]),
}).strict();
export const botMainCreateFailureSchema = z.object({
  code: text.regex(/^BOT_[A-Z0-9_]+$/), status: z.number().int().min(400).max(599),
  state: z.enum(['needs-you', 'outcome-unknown', 'failed', 'refused']),
}).strict();
export const botMainCreateReplySchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), result: botMainCreateResultSchema }).strict(),
  z.object({ ok: z.literal(false), error: botMainCreateFailureSchema }).strict(),
]);
export const botMainCreateSettlementSchema = botMainCreateInboxSchemas.settlementSchema.omit({ reply: true })
  .extend({ reply: botMainCreateReplySchema }).strict().refine(matchesIdentity)
  .refine(({ request, reply }) => !reply.ok || reply.result.sessionId !== request.sessionId
    && (reply.result.projectId === undefined || reply.result.projectId === request.parameters.projectId));
export const BOT_MAIN_CREATE_OPERATIONS = {
  'main-create-pending': { input: botMainRequestSchema, reply: botMainCreatePageSchema },
  'main-create-settle': { input: botMainRequestSchema.extend({ settlement: botMainCreateSettlementSchema }).strict(),
    reply: z.object({ settled: z.literal(true) }).strict() },
};
export type BotMainCreateCaller = z.output<typeof botMainCreateCallerSchema>;
export type BotMainCreateParameters = z.output<typeof botMainCreateParametersSchema>;
export type BotMainCreateRequest = z.output<typeof botMainCreateRequestSchema>;
export type BotMainCreatePending = z.output<typeof botMainCreatePageSchema>['requests'][number];
export type BotMainCreateResult = z.output<typeof botMainCreateResultSchema>;
export type BotMainCreateSettlement = z.output<typeof botMainCreateSettlementSchema>;
