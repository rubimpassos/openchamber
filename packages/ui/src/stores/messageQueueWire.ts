import { z } from 'zod';
import { contextPartMetadataSchema } from '@/lib/messages/contextParts';
import { serverAttachmentSchema } from './messageQueueAttachments';

export const serverSendConfigSchema = z.object({
    providerID: z.string().min(1),
    modelID: z.string().min(1),
    agent: z.string().optional(),
    variant: z.string().optional(),
});

const serverGoal = z.object({
    objective: z.string().min(1).optional(),
    tokenBudget: z.number().int().positive().nullable(),
});

const serverContextPart = z.discriminatedUnion('kind', [
    z.object({
        kind: z.literal('context'),
        text: z.string(),
        metadata: contextPartMetadataSchema,
        instructions: z.string().optional(),
    }),
    z.object({ kind: z.literal('instruction'), text: z.string() }),
    z.object({ kind: z.literal('synthetic'), text: z.string() }),
]);

const serverItemBase = z.object({
    id: z.string().min(1),
    createdAt: z.number(),
    content: z.string(),
    text: z.string(),
    agentMention: z.string().optional(),
    attachments: z.array(serverAttachmentSchema),
    context: z.array(serverContextPart).optional(),
    contextPreview: z.string().optional(),
    sendConfig: serverSendConfigSchema,
    goal: serverGoal.optional(),
});

const scheduledTask = z.object({ projectId: z.string().min(1), taskId: z.string().min(1) });
const serverOrigin = z.object({ kind: z.enum(['pr-fix-loop', 'pr-stack', 'bot']), id: z.string().min(1) });
const inheritedSelection = serverSendConfigSchema.partial();
const serverItem = z.union([
    serverItemBase.extend({ scheduledTask, sendConfig: inheritedSelection }),
    serverItemBase.extend({ origin: serverOrigin, sendConfig: inheritedSelection }),
    serverItemBase,
]);

export const serverSessionSchema = z.object({
    queueOwner: z.string().optional(),
    sessionId: z.string().min(1),
    directory: z.string(),
    items: z.array(serverItem),
    sendingId: z.string().nullable(),
});

const ownerSnapshot = z.object({ revision: z.number(), sessions: z.array(serverSessionSchema) });
export const serverSnapshotSchema = z.union([
    ownerSnapshot.extend({ conversation: ownerSnapshot.optional(), work: ownerSnapshot.optional() }),
    z.object({ work: ownerSnapshot, conversation: ownerSnapshot.optional() }),
]);

export const serverSessionResponseSchema = z.object({
    revision: z.number(),
    session: serverSessionSchema,
});

export const serverTakeResponseSchema = serverSessionResponseSchema.extend({ item: serverItem });
export const serverTakeAllResponseSchema = serverSessionResponseSchema.extend({ items: z.array(serverItem) });

export type QueueScheduledTask = z.infer<typeof scheduledTask>;
export type ServerQueueOrigin = z.infer<typeof serverOrigin>;
export type OwnerSnapshot = z.infer<typeof ownerSnapshot>;
export type ServerQueueSnapshot = z.infer<typeof serverSnapshotSchema>;
export type ServerQueueSession = z.infer<typeof serverSessionSchema>;
export type ServerQueueItem = z.infer<typeof serverItem>;
