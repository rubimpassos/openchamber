export interface CutSession {
  sessionId: string;
  resumeId?: string;
  resumeAttempted?: boolean;
  announced?: boolean;
}

export const busySessionIds = (
  states: ReadonlyMap<string, { status: string }>,
  activityPhases: ReadonlyMap<string, { phase: string }>,
) => {
  const ids = new Set<string>();
  for (const [sessionId, state] of states) {
    if (state.status === 'busy' || state.status === 'retry') ids.add(sessionId);
  }
  for (const [sessionId, activity] of activityPhases) {
    if (activity.phase === 'busy') ids.add(sessionId);
  }
  return ids;
};

interface ShutdownRecoveryDependencies {
  busySessionIds: () => Set<string>;
  isolatedSessionIds: ReadonlyMap<string, string>;
  restartResumeTimers: ReadonlyMap<string, unknown>;
  restartResumes: Map<string, { id: string; attempted: boolean }>;
  latestUserMessages: ReadonlyMap<string, string>;
  sessionStates: ReadonlyMap<string, { lastEventAt: number }>;
  interruptSessions: (sessionIds: Iterable<string>) => { sessionIds: string[]; autoResumeSessionIds: string[] };
}

export const createShutdownRecovery = ({
  busySessionIds,
  isolatedSessionIds,
  restartResumeTimers,
  restartResumes,
  latestUserMessages,
  sessionStates,
  interruptSessions,
}: ShutdownRecoveryDependencies) => {
  const listSessionsCutByShutdown = (): CutSession[] => {
    const busy = busySessionIds();
    const ids = new Set([...busy, ...restartResumeTimers.keys()]);
    return [...ids]
      .filter((sessionId) => !isolatedSessionIds.has(sessionId))
      .map((sessionId) => {
        const resume = restartResumes.get(sessionId);
        const cut: CutSession = { sessionId };
        if (resume) Object.assign(cut, { resumeId: resume.id, resumeAttempted: resume.attempted });
        if (!busy.has(sessionId)) cut.announced = true;
        return cut;
      });
  };

  const interruptSessionsCutByShutdown = (sessions: readonly CutSession[], readAt: number) => {
    const cut = sessions.filter(({ sessionId }) => {
      const state = sessionStates.get(sessionId);
      return !latestUserMessages.has(sessionId) && !(state && state.lastEventAt >= readAt);
    });
    for (const { sessionId, resumeId, resumeAttempted } of cut) {
      if (resumeId) restartResumes.set(sessionId, { id: resumeId, attempted: resumeAttempted === true });
    }
    return interruptSessions(cut.map(({ sessionId }) => sessionId));
  };

  return { listSessionsCutByShutdown, interruptSessionsCutByShutdown };
};
