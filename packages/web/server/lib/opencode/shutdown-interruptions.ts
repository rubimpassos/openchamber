import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import { writeFileAtomic } from './atomic-write.js';
import type { CutSession, createSessionRuntime } from './session-runtime.js';
import type { RestartRecovery } from '../session-interruption/announce.js';

const FILE_NAME = 'sessions-cut-by-shutdown.json';
export const SHUTDOWN_INTERRUPTIONS_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const fileSchema = z.object({
  savedAt: z.number(),
  openCodePid: z.number().optional(),
  sessions: z.array(z.object({
    sessionId: z.string().min(1),
    resumeId: z.string().min(1).optional(),
    resumeAttempted: z.boolean().optional(),
    announced: z.boolean().optional(),
  })),
});

const toCutSession = ({ sessionId, resumeId, resumeAttempted, announced }: z.infer<typeof fileSchema>['sessions'][number]) => {
  const cut: CutSession = { sessionId };
  if (resumeId !== undefined) cut.resumeId = resumeId;
  if (resumeAttempted !== undefined) cut.resumeAttempted = resumeAttempted;
  if (announced !== undefined) cut.announced = announced;
  return cut;
};

export const createShutdownInterruptionsStore = ({ dataDir, now = Date.now }: { dataDir: string; now?: () => number }) => {
  const filePath = path.join(dataDir, FILE_NAME);

  const save = (sessions: readonly CutSession[], openCodePid?: number | null) => {
    if (sessions.length === 0) {
      fs.rmSync(filePath, { force: true });
      return;
    }
    fs.mkdirSync(dataDir, { recursive: true });
    writeFileAtomic(filePath, JSON.stringify({ savedAt: now(), openCodePid: openCodePid ?? undefined, sessions }));
  };

  const take = (runningOpenCodePid?: number | null): CutSession[] => {
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
      throw error;
    }
    fs.rmSync(filePath, { force: true });
    const parsed = fileSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) throw new Error(`Unreadable ${FILE_NAME}: ${parsed.error.message}`);
    if (now() - parsed.data.savedAt > SHUTDOWN_INTERRUPTIONS_MAX_AGE_MS) return [];
    if (parsed.data.openCodePid !== undefined && parsed.data.openCodePid === runningOpenCodePid) return [];
    return parsed.data.sessions.map(toCutSession);
  };

  return { save, take };
};

type CutSessionRuntime = Pick<ReturnType<typeof createSessionRuntime>, 'listSessionsCutByShutdown' | 'interruptSessionsCutByShutdown'>;

export const createShutdownInterruptions = ({ dataDir, sessionRuntime, readOpenCodePid, announce }: {
  dataDir: string;
  sessionRuntime: CutSessionRuntime;
  readOpenCodePid: () => number | null | undefined;
  announce: (recovery: RestartRecovery, cause: string) => void;
}) => {
  const store = createShutdownInterruptionsStore({ dataDir });
  let restored = false;

  const save = () => {
    try {
      store.save(sessionRuntime.listSessionsCutByShutdown(), readOpenCodePid());
    } catch (error) {
      console.warn('Failed to save the sessions this shutdown interrupts:', error instanceof Error ? error.message : error);
    }
  };

  const restore = (runningSessionIds: readonly string[], readAt: number) => {
    if (restored) return;
    restored = true;
    let saved: CutSession[];
    try {
      saved = store.take(readOpenCodePid());
    } catch (error) {
      console.warn('Failed to read the sessions the last shutdown interrupted:', error instanceof Error ? error.message : error);
      return;
    }
    const running = new Set(runningSessionIds);
    const cut = saved.filter(({ sessionId }) => !running.has(sessionId));
    if (cut.length === 0) return;
    const recovery = sessionRuntime.interruptSessionsCutByShutdown(cut, readAt);
    console.log(`[session-runtime] resuming ${recovery.sessionIds.length} session(s) the last shutdown interrupted`);
    const announced = new Set(cut.filter((session) => session.announced).map(({ sessionId }) => sessionId));
    const unannounced = (ids: string[]) => ids.filter((sessionId) => !announced.has(sessionId));
    announce({
      sessionIds: unannounced(recovery.sessionIds),
      autoResumeSessionIds: unannounced(recovery.autoResumeSessionIds),
    }, 'server-restart');
  };

  return { save, restore };
};
