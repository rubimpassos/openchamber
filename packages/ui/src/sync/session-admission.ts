import { OpencodeApiError, opencodeClient } from '@/lib/opencode/client';
import { requestOpenCodeTrust } from '@/lib/opencodeTrust';
import { normalizePath } from '@/lib/pathNormalization';
import { getRuntimeKey, subscribeRuntimeEndpointWillChange } from '@/lib/runtime-switch';
import { resolveGlobalSessionDirectory, useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { getAdmissionNavigationRevision, useSessionUIStore } from './session-ui-store';
import { subscribeGlobalSessionMoves } from './session-moves';
import { isSessionDirectoryAdmitted, resolveAdmittedLineageDirectory } from './session-admission-rule';
import { ensureChatsRootDirectory } from '@/lib/chatDirectories';
import { isVSCodeRuntime } from '@/lib/desktop';
import { refreshSpaceArchives } from '@/lib/spaces/space-archives';
import { isSpaceDirectory } from '@/lib/spaces/space-route';

export const isSessionAdmitted = (directory: string | null | undefined): boolean => isSessionDirectoryAdmitted(
  directory, useProjectsStore.getState().projects, useSessionUIStore.getState().availableWorktreesByProject,
);

const admittedLineageDirectory = (sessionId: string): string | null => resolveAdmittedLineageDirectory(
  sessionId, useGlobalSessionsStore.getState().entityById, isSessionAdmitted,
);

export const withAdmittedLineage = (sessionId: string, directory: string | null): string | null => (
  directory && !isSessionAdmitted(directory) ? admittedLineageDirectory(sessionId) ?? directory : directory
);

const ADMISSION_WAIT_MS = 10_000;

const waitUntilAdmitted = (directory: string): Promise<void> => new Promise((resolve) => {
  const finish = () => { clearTimeout(timer); stopProjects(); stopTopology(); resolve(); };
  const check = () => { if (isSessionAdmitted(directory)) finish(); };
  const timer = setTimeout(finish, ADMISSION_WAIT_MS);
  const stopProjects = useProjectsStore.subscribe((state, previous) => { if (state.projects !== previous.projects) check(); });
  const stopTopology = useSessionUIStore.subscribe((state, previous) => {
    if (state.availableWorktreesByProject !== previous.availableWorktreesByProject) check();
  });
});

const waitUntilRecordedIn = (sessionId: string, directory: string): Promise<boolean> => new Promise((resolve) => {
  const recorded = (): boolean | null => {
    const session = useGlobalSessionsStore.getState().entityById.get(sessionId);
    return session ? normalizePath(resolveGlobalSessionDirectory(session)) === directory : null;
  };
  const initial = recorded();
  if (initial !== false) { resolve(true); return; }
  const finish = (value: boolean) => { clearTimeout(timer); stop(); resolve(value); };
  const timer = setTimeout(() => finish(false), ADMISSION_WAIT_MS);
  const stop = useGlobalSessionsStore.subscribe((state, previous) => {
    if (state.entityById !== previous.entityById && recorded() !== false) finish(true);
  });
});

const pending = new Map<string, { sessionIds: Map<string, boolean>; request: Promise<string | null> }>();
let generation = 0;
subscribeRuntimeEndpointWillChange(() => { generation += 1; pending.clear(); });

const tryAdmitSession = (sessionId: string, directory: string, deliberate = false): Promise<string | null> => {
  const normalized = normalizePath(directory);
  if (!normalized) return Promise.resolve(null);
  if (isSessionAdmitted(normalized)) return Promise.resolve(normalized);
  const runtimeKey = getRuntimeKey();
  const version = generation;
  const key = `${runtimeKey}:${normalized}`;
  const existing = pending.get(key);
  const indexed = useGlobalSessionsStore.getState().entityById.has(sessionId);
  if (existing) { existing.sessionIds.set(sessionId, indexed); return existing.request; }
  const sessionIds = new Map([[sessionId, indexed]]);
  const currentSession = (canonical: string | null = null): string | null => {
    if (runtimeKey !== getRuntimeKey() || version !== generation) return null;
    for (const [id, wasIndexed] of sessionIds) {
      const session = useGlobalSessionsStore.getState().entityById.get(id);
      if (!session) {
        if (!wasIndexed) return id;
        continue;
      }
      const recorded = normalizePath(resolveGlobalSessionDirectory(session));
      if (recorded === normalized || (canonical !== null && recorded === canonical)) return id;
    }
    return null;
  };
  const request = (async () => {
    // A deleted space's archive is admitted by the archive list alone and never registered as a project, so the
    // list is read again before a folder it does not name is taken for an outside one. A failed read admits nothing.
    if (!isVSCodeRuntime()) await Promise.all([ensureChatsRootDirectory(), refreshSpaceArchives()]);
    if (!currentSession()) return null;
    if (isSessionAdmitted(normalized)) return normalized;
    if (!await requestOpenCodeTrust(normalized, { deliberate, background: !deliberate, throwOnError: true })) return null;
    const currentId = currentSession();
    if (!currentId) return null;
    if (isSessionAdmitted(normalized)) return normalized;
    const confirmed = normalizePath(await useProjectsStore.getState().adoptSessionProject(
      currentId, normalized, (directory) => currentSession(normalizePath(directory)) !== null,
    ));
    if (!confirmed) return null;
    if (confirmed !== normalized && !await waitUntilRecordedIn(currentId, confirmed)) return null;
    if (!isSessionAdmitted(confirmed)) await waitUntilAdmitted(confirmed);
    return isSessionAdmitted(confirmed) ? confirmed : null;
  })().finally(() => { if (pending.get(key)?.request === request) pending.delete(key); });
  pending.set(key, { sessionIds, request });
  return request;
};

export const admitSession = (sessionId: string, directory: string, deliberate = false): Promise<string | null> => (
  tryAdmitSession(sessionId, directory, deliberate).catch((error) => {
    console.warn('[session-admission] Could not register the session project:', error);
    return null;
  })
);

/**
 * Reads where a session no list names yet lives. The host's OpenCode holds every host chat, a deleted space's
 * archive included, and is asked without a directory: the server refuses a read of Bot work that names a folder
 * the chat is not in. A window whose folder is a space asks that space first, since its chats exist in its own
 * OpenCode alone. That folder is only the last one this browser had open, so the space may be gone or may not
 * hold the chat, and the host is asked next. A refusal ends the open: it is never asked again under another address.
 */
export const readUnlistedSessionDirectory = async (sessionId: string): Promise<string | null> => {
  const selected = opencodeClient.getDirectory();
  const inSpace = isSpaceDirectory(selected)
    ? await opencodeClient.getSession(sessionId, selected).catch((error) => {
      if (error instanceof OpencodeApiError && error.status === 403) throw error;
      return null;
    })
    : null;
  return resolveGlobalSessionDirectory(inSpace ?? await opencodeClient.getSessionUnscoped(sessionId));
};

let pendingOpen: { readonly runtimeKey: string; readonly settled: Promise<void> } | null = null;

/**
 * The open still resolving its session's folder on this runtime, if any. It selects that session, or nothing,
 * before it settles. An open left behind on another runtime selects nothing here and holds nothing back.
 */
export const pendingSessionOpen = (): Promise<void> | null => (
  pendingOpen?.runtimeKey === getRuntimeKey() ? pendingOpen.settled : null
);

export const trackSessionOpen = (open: Promise<void>): void => {
  const settled = open
    .catch((error) => console.warn('[session-admission] Could not open the session:', error))
    .finally(() => { if (pendingOpen?.settled === settled) pendingOpen = null; });
  pendingOpen = { runtimeKey: getRuntimeKey(), settled };
};

const RETRY_DELAYS = [1000, 2000, 4000];
type AdmissionAttempt = { sessionId: string; retries: number; timer: ReturnType<typeof setTimeout> | null };

export const subscribeSessionAdmission = (): (() => void) => {
  let disposed = false;
  const runtimeKey = getRuntimeKey();
  const version = generation;
  const attempted = new Map<string, AdmissionAttempt>();
  const current = () => !disposed && runtimeKey === getRuntimeKey() && version === generation;
  const forgetAttempt = (directory: string) => {
    const attempt = attempted.get(directory);
    if (attempt && attempt.timer !== null) clearTimeout(attempt.timer);
    attempted.delete(directory);
  };
  const check = (directory: string, attempt: AdmissionAttempt) => {
    if (!current() || attempted.get(directory) !== attempt) return;
    void tryAdmitSession(attempt.sessionId, directory).then(() => {
      if (attempted.get(directory) === attempt) attempted.delete(directory);
      gateSelection();
    }, (error) => {
      if (!current() || attempted.get(directory) !== attempt) return;
      console.warn('[session-admission] Could not register the session project:', error);
      const delay = RETRY_DELAYS[attempt.retries++];
      if (delay === undefined) { attempted.delete(directory); return; }
      attempt.timer = setTimeout(() => { attempt.timer = null; check(directory, attempt); }, delay);
    });
  };
  const stopMoves = subscribeGlobalSessionMoves(({ sessionId, from, to }) => {
    if (!current() || isVSCodeRuntime() || !isSessionAdmitted(from) || isSessionAdmitted(to)) return;
    forgetAttempt(to);
    const attempt: AdmissionAttempt = { sessionId, retries: 0, timer: null };
    attempted.set(to, attempt);
    check(to, attempt);
  });
  let parked: { id: string; revision: number } | null = null;
  const gateSelection = () => {
    if (!current()) return;
    const ui = useSessionUIStore.getState();
    const records = useGlobalSessionsStore.getState().entityById;
    if (parked) {
      const record = records.get(parked.id);
      const directory = record ? resolveGlobalSessionDirectory(record) : null;
      if (ui.currentSessionId || parked.revision !== getAdmissionNavigationRevision() || !directory) parked = null;
      else if (isSessionAdmitted(directory)) {
        const { id } = parked;
        parked = null;
        void ui.setCurrentSession(id, directory);
        return;
      }
    }
    const selectedRecord = ui.currentSessionId ? records.get(ui.currentSessionId) : null;
    const selectedDirectory = selectedRecord ? resolveGlobalSessionDirectory(selectedRecord) : ui.currentSessionDirectory;
    if (ui.currentSessionId && selectedDirectory && !isSessionAdmitted(selectedDirectory) && !admittedLineageDirectory(ui.currentSessionId)) {
      const id = ui.currentSessionId;
      ui.setCurrentSession(null);
      parked = { id, revision: getAdmissionNavigationRevision() };
    }
  };
  const stopSessions = useGlobalSessionsStore.subscribe((state, previous) => {
    if (state.entityById !== previous.entityById) gateSelection();
  });
  const stopProjects = useProjectsStore.subscribe((state, previous) => { if (state.projects !== previous.projects) gateSelection(); });
  const stopUI = useSessionUIStore.subscribe((state, previous) => {
    if (state.currentSessionId !== previous.currentSessionId || state.currentSessionDirectory !== previous.currentSessionDirectory || state.availableWorktreesByProject !== previous.availableWorktreesByProject) gateSelection();
  });
  gateSelection();
  return () => {
    disposed = true;
    for (const directory of attempted.keys()) forgetAttempt(directory);
    stopMoves(); stopSessions(); stopProjects(); stopUI();
  };
};
