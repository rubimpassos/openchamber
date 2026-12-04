import { z } from 'zod';
import { botMainCreateRequestSchema } from './bot-service-main-inbox-contract.js';
import { botNativeCheckoutOwnerSchema } from './bot-service-native-checkout-contract.js';
import { registeredTransferDirectorySchema } from './registered-transfer-project.js';
import { botMainProjectIdSchema, botSessionSelectionSchema, botMainRequestSchema } from './bot-service-main-contract.js';

const sessionId = z.string().regex(/^ses_[A-Za-z0-9]{8,64}$/);
const projectRegistration = z.string().regex(/^[a-f0-9]{64}$/);
export const botNativeWorkAllocationSchema = z.object({
  request: botMainCreateRequestSchema,
  owner: botNativeCheckoutOwnerSchema.extend({ sessionId }).strict(),
}).strict().refine(({ request, owner }) => owner.botId === request.main.capture.botId
  && owner.sessionId !== request.sessionId);
export const botNativeWorkCreateSchema = botNativeWorkAllocationSchema.safeExtend({
  projectRegistration,
}).strict();
export const botNativeWorkCreatedSchema = z.object({
  sessionId, projectId: botMainProjectIdSchema,
  directory: registeredTransferDirectorySchema,
  selection: botSessionSelectionSchema,
  promptDispatched: z.boolean(), dispatchedAsCommand: z.literal(false),
  promptError: z.string().min(1).max(100_000).optional(),
}).strict();
export const botNativeWorkTargetSchema = z.object({
  sessionId, directory: registeredTransferDirectorySchema,
}).strict();
export const botNativeWorkAdmitSchema = botNativeWorkTargetSchema.extend({
  main: botMainRequestSchema,
  projectId: botMainProjectIdSchema,
  projectRegistration,
  setupProjectRegistration: projectRegistration,
}).strict().refine(({ sessionId, main }) => sessionId !== main.capture.session.sessionId);
export const botNativeWorkAdmittedSchema = botNativeWorkTargetSchema.extend({
  projectId: botMainProjectIdSchema,
}).strict();
export const BOT_NATIVE_WORK_OPERATIONS = {
  'native-work-create': { input: botNativeWorkCreateSchema, reply: botNativeWorkCreatedSchema },
  'native-work-admit': { input: botNativeWorkAdmitSchema, reply: botNativeWorkAdmittedSchema },
};
export type BotNativeWorkAdmit = z.output<typeof botNativeWorkAdmitSchema>;
export type BotNativeWorkTarget = z.output<typeof botNativeWorkTargetSchema>;
export type BotNativeWorkCreate = z.output<typeof botNativeWorkCreateSchema>;
export type BotNativeWorkAllocation = z.output<typeof botNativeWorkAllocationSchema>;
export type BotNativeWorkCreated = z.output<typeof botNativeWorkCreatedSchema>;
