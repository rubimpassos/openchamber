import { z } from 'zod';
import { nativeCheckoutOwnerKeySchema } from '../bots/production-worktree-contracts.js';
import { sha, text } from '../bots/services/contracts.js';
import { nativeBotCheckoutSourceSchema } from '../spaces/transfer-bundle.js';
import { registeredTransferDirectorySchema } from './registered-transfer-project.js';
import { botSnapshotSchema } from './bot-service-native-checkout-snapshot-contract.js';

const id = text.max(256);
const sessionId = z.string().regex(/^ses_[A-Za-z0-9]{1,128}$/);
export const botNativeCheckoutOwnerSchema = nativeCheckoutOwnerKeySchema.extend({
  botId: id, sessionId,
});
const ownerRequest = { projectId: id, owner: botNativeCheckoutOwnerSchema.readonly() };
export const botNativeCheckoutRequestSchema = z.object(ownerRequest).strict().readonly();
const source = nativeBotCheckoutSourceSchema.extend({ projectId: id, botId: id, sessionId }).readonly();
export const botNativeCheckoutAssociationSchema = z.object({
  spaceId: z.string().regex(/^[a-f0-9]{12}$/), source,
}).strict().readonly();
const associatedFields = { ...ownerRequest, association: botNativeCheckoutAssociationSchema };
export const botNativeCheckoutInspectionRequestSchema = z.object(associatedFields).strict().readonly();
export const botNativeCheckoutAdoptionRequestSchema = z.object({ ...associatedFields, resultSha: sha }).strict().readonly();
const checkout = z.object({
  directory: registeredTransferDirectorySchema,
  source,
}).strict().refine((value) => value.directory !== value.source.projectDirectory).readonly();

const checkpointFields = {
  spaceId: z.string().regex(/^[a-f0-9]{12}$/), startSha: sha, regressionSha: sha, resultSha: sha, parentSha: sha,
};
export const botNativeCheckpointRequestSchema = z.object({
  ...ownerRequest, checkpoint: z.object(checkpointFields).strict().readonly(),
}).strict().readonly();
const checkpointEvidence = z.object({
  ...checkpointFields, source,
  testFiles: z.array(z.string().min(1).max(4096)).min(1).max(2000).readonly(),
}).strict().readonly();

export const BOT_NATIVE_CHECKOUT_OPERATIONS = {
  'native-checkout-create': { input: botNativeCheckoutRequestSchema, reply: checkout },
  'native-checkout-resolve': { input: botNativeCheckoutRequestSchema, reply: checkout.nullable() },
  'native-checkout-read-checkpoint': { input: botNativeCheckpointRequestSchema, reply: checkpointEvidence },
  'native-checkout-inspect': { input: botNativeCheckoutInspectionRequestSchema,
    reply: z.object({ association: botNativeCheckoutAssociationSchema, snapshot: botSnapshotSchema }).strict() },
  'native-checkout-adopt-isolated': { input: botNativeCheckoutAdoptionRequestSchema,
    reply: z.object({ association: botNativeCheckoutAssociationSchema, headSha: sha }).strict() },
};
export type BotNativeCheckoutRequest = z.output<typeof botNativeCheckoutRequestSchema>;
export type BotNativeCheckout = z.output<typeof checkout>;
export type BotNativeCheckpointRequest = z.output<typeof botNativeCheckpointRequestSchema>;
export type BotNativeCheckpointEvidence = z.output<typeof checkpointEvidence>;
export type BotNativeCheckoutInspectionRequest = z.output<typeof botNativeCheckoutInspectionRequestSchema>;
export type BotNativeCheckoutAdoptionRequest = z.output<typeof botNativeCheckoutAdoptionRequestSchema>;
