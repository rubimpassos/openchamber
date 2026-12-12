import { buildRestartNotification } from '../notifications/restart-notification.js';
import type { NotificationPayload } from '../notifications/contracts.js';
import { restartInterruptedNotification } from './restart.js';
import type { createSessionInterruptionRuntime } from './runtime.js';

export interface RestartRecovery {
  sessionIds: string[];
  autoResumeSessionIds: string[];
}

export const createRestartAnnouncer = ({ interruptions, notify }: {
  interruptions: Pick<ReturnType<typeof createSessionInterruptionRuntime>, 'recordRestartInterruptions'> | null;
  notify: (notice: NotificationPayload) => void;
}) => (recovery: RestartRecovery, cause: string) => {
  if (!interruptions || recovery.sessionIds.length === 0) return;
  void interruptions.recordRestartInterruptions({ ...recovery, cause })
    .then((recordedSessions) => {
      const details = new Map(recordedSessions.map((session) => [session.sessionId, session]));
      const sessions = recovery.sessionIds.map((sessionId) => details.get(sessionId) ?? { sessionId, directory: null, title: null });
      const notice = { ...restartInterruptedNotification(sessions), ...buildRestartNotification(recovery) };
      notify(notice);
    })
    .catch((error) => console.warn('Failed to announce sessions interrupted by the OpenCode restart:', error?.message ?? error));
};
