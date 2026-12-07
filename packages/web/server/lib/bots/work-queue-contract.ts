import path from 'node:path';
import { z } from 'zod';
import type { MessageQueueOptions, QueuedGoal } from '../message-queue/runtime.js';
import type { QueuedSessionGoalPreparation } from '../message-queue/goal-preparation.js';
import type { createBotWorkSessions } from './work-sessions.js';
import type { SessionNativeDispatch } from '../openchamber-sessions/dispatch-admission.js';

const text = z.string().min(1);
export const workQueueCaptureSchema = z.object({
  spaceId: z.string().regex(/^[a-f0-9]{12}$/),
  rootSessionId: text, botId: text, projectId: text, hostDirectory: text,
  directory: text, providerID: text,
}).refine((capture) => capture.directory.startsWith(`/spaces/${capture.spaceId}/`)
  && path.posix.normalize(capture.directory) === capture.directory).readonly();
export const storedWorkQueueCaptureSchema = z.object({ version: z.literal(1), capture: workQueueCaptureSchema }).strict();

export type BotWorkQueueCapture = z.output<typeof workQueueCaptureSchema>;
export type BotWorkQueueTarget = {
  readonly capture: BotWorkQueueCapture;
  readonly sessionId: string;
};
export type BotWorkQueuedGoalPreparation = QueuedSessionGoalPreparation & { readonly operationId: string };
export type BotWorkQueueSpace = {
  readonly dispatchAdmission: 'queue' | 'captured';
  readonly fetchInCapturedSpace: NonNullable<MessageQueueOptions['fetchImpl']>;
  readonly syncKnowledgeInCapturedSpace: (target: BotWorkQueueTarget) => Promise<void>;
  readonly prepareGoalInCapturedSpace: (input: BotWorkQueuedGoalPreparation) => Promise<void>;
};
export type BotWorkQueueOptions = {
  readonly dataDir: string;
  readonly capture: BotWorkQueueCapture;
  readonly readWorkSession: ReturnType<typeof createBotWorkSessions>['read'];
  readonly assertCurrentWorkDispatch: (target: BotWorkQueueTarget) => Promise<void>;
  readonly readReadyCapturedSpace: (capture: BotWorkQueueCapture) => Promise<BotWorkQueueSpace>;
  readonly globalEventHub: MessageQueueOptions['globalEventHub'];
  readonly onPromptSent?: MessageQueueOptions['onPromptSent'];
  readonly dispatchNative?: (input: Parameters<SessionNativeDispatch>[0] & {
    readonly target: BotWorkQueueTarget;
    readonly goal: QueuedGoal | null;
    readonly isCurrent: () => boolean;
  }) => ReturnType<SessionNativeDispatch>;
  readonly publishCapturedQueueUpdate: (input: {
    readonly capture: BotWorkQueueCapture;
    readonly event: Parameters<NonNullable<MessageQueueOptions['broadcastGlobalUiEvent']>>[0];
  }) => void;
};
