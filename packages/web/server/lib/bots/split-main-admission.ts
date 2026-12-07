import type { createOwnerBotMainSessions } from './owner-main-sessions.js';
import type { createAgentBotMainSessions } from '../agent-server/bot-service-main.js';
import type { BotUpstream } from '../agent-server/bot-services.types.js';
import { requestAgentArchive } from '../openchamber-sessions/agent-archive.js';
import { BotServiceError } from './services/contracts.js';

type Mains = ReturnType<typeof createOwnerBotMainSessions>;
type Capture = Parameters<Mains['withCurrent']>[0];
type Owners = Parameters<typeof createAgentBotMainSessions>[1];
export type MainArchiveInput = {
  readonly archivedAt: number | null;
  readonly directories: readonly string[];
};

export function createSplitMainAdmission(options: Pick<Owners, 'readBot' | 'resolveProject'> & {
  readonly mains: Pick<Mains, 'read'>;
  readonly execution: Pick<ReturnType<typeof createAgentBotMainSessions>, 'read' | 'sync'>;
  readonly upstream: BotUpstream;
}) {
  const read = async (capture: Capture, refreshPurpose: boolean, allowArchived = false) => {
    const project = await options.resolveProject(capture.projectId);
    const recorded = await options.mains.read(capture.capture.botId);
    const current = await options.execution.read(capture.capture.botId);
    const bot = await options.readBot(capture.capture.botId);
    const registered = await options.resolveProject(capture.projectId);
    if (!bot?.enabled || !Object.hasOwn(bot.projects, capture.projectId)
      || !project || registered?.path !== project.path) {
      throw new BotServiceError('BOT_PROJECT_ACCESS_REQUIRED', 'The current main needs its registered project grant.', 'refused', 403);
    }
    if (!recorded || current.session.sessionId !== recorded.sessionId
      || current.session.createdAt !== recorded.createdAt || current.session.directory !== recorded.directory) {
      throw new BotServiceError('BOT_MAIN_SESSION_MISMATCH', 'The current main address could not be verified.', 'refused', 403);
    }
    if (current.archived && !allowArchived) throw new BotServiceError('BOT_MAIN_SESSION_ARCHIVED', 'The current Bot main is archived.', 'refused', 409);
    if (!refreshPurpose) return recorded;
    const synchronized = await options.execution.sync(capture.capture.botId);
    if (synchronized.sessionId !== recorded.sessionId || synchronized.createdAt !== recorded.createdAt
      || synchronized.directory !== recorded.directory) {
      throw new BotServiceError('BOT_MAIN_SESSION_MISMATCH', 'The synchronized main address could not be verified.', 'refused', 403);
    }
    const admitted = await options.readBot(capture.capture.botId);
    if (!admitted?.enabled || !Object.hasOwn(admitted.projects, capture.projectId)
      || (await options.resolveProject(capture.projectId))?.path !== project.path) {
      throw new BotServiceError('BOT_PROJECT_ACCESS_REQUIRED', 'The current main needs its registered project grant.', 'refused', 403);
    }
    return recorded;
  };
  return {
    read,
    archive: async (capture: Capture, input: MainArchiveInput) => {
      const current = await read(capture, false, true);
      if (input.directories.some((directory) => directory !== current.directory)) {
        throw new BotServiceError('BOT_MAIN_SCOPE_MISMATCH', 'The archive operation needs the verified main directory.', 'refused', 403);
      }
      const result = await requestAgentArchive(options.upstream, {
        ids: [current.sessionId], archivedAt: input.archivedAt,
      }, { headers: { 'x-opencode-directory': encodeURIComponent(current.directory) } });
      return result.applied.length === 1;
    },
  };
}
