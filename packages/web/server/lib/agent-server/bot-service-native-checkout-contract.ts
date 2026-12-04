import { z } from 'zod';
import { nativeCheckoutOwnerKeySchema } from '../bots/production-worktree-contracts.js';
import { text } from '../bots/services/contracts.js';
import { nativeBotCheckoutSourceSchema } from '../spaces/transfer-bundle.js';
import { registeredTransferDirectorySchema } from './registered-transfer-project.js';

const id = text.max(256);
const sessionId = z.string().regex(/^ses_[A-Za-z0-9]{1,128}$/);
export const botNativeCheckoutOwnerSchema = nativeCheckoutOwnerKeySchema.extend({
  botId: id, sessionId,
});
export const botNativeCheckoutRequestSchema = z.object({ projectId: id, owner: botNativeCheckoutOwnerSchema.readonly() }).strict().readonly();
const checkout = z.object({
  directory: registeredTransferDirectorySchema,
  source: nativeBotCheckoutSourceSchema.extend({
    projectId: id, botId: id, sessionId,
  }).readonly(),
}).strict().refine((value) => value.directory !== value.source.projectDirectory).readonly();

export const BOT_NATIVE_CHECKOUT_OPERATIONS = {
  'native-checkout-create': { input: botNativeCheckoutRequestSchema, reply: checkout },
  'native-checkout-resolve': { input: botNativeCheckoutRequestSchema, reply: checkout.nullable() },
};
export type BotNativeCheckoutRequest = z.output<typeof botNativeCheckoutRequestSchema>;
export type BotNativeCheckout = z.output<typeof checkout>;
