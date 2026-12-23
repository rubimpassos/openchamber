import { z } from 'zod';

import { botsRouteTargetSchema, type BotsRouteTarget } from '@/lib/router/types';

export interface NotificationPayload {
  title?: string;
  body?: string;

  tag?: string;
  kind?: string;
  sessionId?: string;
  messageId?: string;
  directory?: string;
  itemUrl?: string;
  workflowRunId?: string;
  /** With a session, the guest to reveal beside it (a `browser.requestHelp` deep link, desktop only); alone, the extension page to open. */
  guestId?: string;
  runtimeKey?: string;
  /** Exact Bots item to open, including when there is no stage session. */
  readonly botTarget?: BotsRouteTarget;
  requireHidden?: boolean;
  showWhenFocused?: boolean;
}

export type OpenchamberNotification = {
  kind?: string
  sessionId?: string
  messageId?: string
  directory?: string
  itemUrl?: string
  workflowRunId?: string
  /** With a session, the guest to reveal beside it (a `browser.requestHelp` deep link, desktop only); alone, the extension page to open. */
  guestId?: string
  title?: string
  body?: string
  tag?: string
  requireHidden?: boolean
  showWhenFocused?: boolean
  toastOnly?: boolean
  desktopNotificationDelivered?: boolean
  desktopStdoutActive?: boolean
  readonly botTarget?: BotsRouteTarget
  /** Every session a restart interrupted (`opencode-restart-interrupted`); `sessionId` is the first. */
  sessions?: Array<{ sessionId: string; directory?: string; title?: string }>
};

export const openchamberNotificationSchema = z.object({
  type: z.literal('openchamber:notification'),
  properties: z
    .object({
      kind: z.string(),
      sessionId: z.string(),
      messageId: z.string(),
      directory: z.string(),
      itemUrl: z.string(),
      workflowRunId: z.string(),
      guestId: z.string(),
      title: z.string(),
      body: z.string(),
      tag: z.string(),
      requireHidden: z.boolean(),
      showWhenFocused: z.boolean(),
      toastOnly: z.boolean(),
      desktopNotificationDelivered: z.boolean(),
      desktopStdoutActive: z.boolean(),
      botTarget: botsRouteTargetSchema,
      sessions: z.array(z.object({ sessionId: z.string().min(1), directory: z.string().optional(), title: z.string().optional() })),
    })
    .partial(),
});

export const notificationPropertiesSchema = z.object({
  title: z.string().optional(),
  body: z.string().optional(),
  tag: z.string().optional(),
  kind: z.string().optional(),
  sessionId: z.string().optional(),
  messageId: z.string().optional(),
  directory: z.string().optional(),
  itemUrl: z.string().optional(),
  workflowRunId: z.string().optional(),
  guestId: z.string().optional(),
  requireHidden: z.boolean().optional(),
  showWhenFocused: z.boolean().optional(),
  toastOnly: z.boolean().optional(),
  botTarget: botsRouteTargetSchema.optional(),
});
