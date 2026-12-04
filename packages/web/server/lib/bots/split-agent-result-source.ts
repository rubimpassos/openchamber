import { z } from 'zod';
import type { AgentUpstream } from '../agent-server/agent-upstream.js';
import type { BotMainRequest } from '../agent-server/bot-service-main-contract.js';
import type { CallOptions, Project } from '../agent-server/bot-services.types.js';
import { registeredTransferDirectorySchema } from '../agent-server/registered-transfer-project.js';
import { isAgentPayloadAllowed } from '../agent-server/session-boundary.js';
import type { DispatchSessionBackend } from '../dispatch-results/runtime.js';
import { createOpenCodeClient } from '../openchamber-sessions/opencode-client.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import type { BotDefinition } from './config.js';
import { BotServiceError } from './services/contracts.js';
import type { BotWorkSessionBinding } from './work-sessions.js';
import { isFunction } from '../shared/guards.js';

type Current = {
  readonly bot: BotDefinition;
  readonly main: BotMainRequest;
  readonly project: Project;
  readonly work: BotWorkSessionBinding;
};
export type SplitAgentResultAdmission = {
  readonly withCurrent: <Result>(sessionId: string,
    operation: (current: Current | null) => Promise<Result>) => Promise<Result>;
  readonly isSpaceSession: (sessionId: string) => boolean;
};
const sessionSchema = z.object({
  id: z.string().min(1), title: z.string().optional(),
  location: z.object({ directory: registeredTransferDirectorySchema }),
  parentID: z.string().nullish(),
  time: z.object({ archived: z.number().nullish() }).optional(),
  metadata: z.object({ openchamber: z.object({
    automation: z.object({ source: z.literal('bot'), role: z.literal('work'),
      botId: z.string(), projectId: z.string(), mainSessionId: z.string() }),
  }) }),
});
const querySchema = z.object({ limit: z.number().int().min(1).max(50), order: z.literal('desc') }).strict();
const statusesSchema = z.record(z.string(), z.unknown());
const activeSchema = z.object({ type: z.literal('running') });
const refuse = (code: string): never => {
  throw new BotServiceError(code, 'The acknowledged agent Bot result source is unavailable.', 'needs-you', 503);
};

export function createSplitAgentResultSource(
  upstream: Pick<AgentUpstream, 'origin' | 'fetch'>, admission: SplitAgentResultAdmission,
) {
  if (!isFunction(admission?.withCurrent) || !isFunction(admission.isSpaceSession)) {
    throw new TypeError('Agent result reads require current owner and placement admission');
  }
  return async (sessionId: string, control: CallOptions = {}): Promise<DispatchSessionBackend> => {
    const requestOptions = control.signal === undefined ? undefined : { signal: control.signal };
    const scope = (current: Current | null) => {
      control.signal?.throwIfAborted();
      if (!current) return refuse('BOT_WORK_SOURCE_UNAVAILABLE');
      const { bot, main, project, work } = current;
      if (!work.agent || work.space || work.role !== 'work' || work.sessionId !== sessionId
        || work.mainSessionId === sessionId || work.parentSessionId !== work.mainSessionId
        || work.botId !== bot.id || main.capture.botId !== bot.id
        || main.capture.session.sessionId !== work.mainSessionId || work.projectId !== project.id
        || work.agent.projectDirectory !== project.path
        || !registeredTransferDirectorySchema.safeParse(work.directory).success
        || admission.isSpaceSession(work.mainSessionId)
        || !isAgentPayloadAllowed({ ...work, projectDirectory: project.path }, admission.isSpaceSession)) {
        return refuse('BOT_WORK_SCOPE_MISMATCH');
      }
      if (!bot.enabled || bot.isolated || !Object.hasOwn(bot.projects, project.id)
        || !Object.hasOwn(bot.projects, main.projectId)) return refuse('BOT_PROJECT_ACCESS_REQUIRED');
      return { directory: work.directory, botId: work.botId, projectId: work.projectId,
        mainSessionId: work.mainSessionId, fingerprint: digestMutationInput({ work, main, project }) };
    };
    const captured = await admission.withCurrent(sessionId, async (current) => scope(current));
    const client = createOpenCodeClient({
      baseUrl: upstream.origin, directory: captured.directory, fetchImpl: upstream.fetch,
    });
    const check = (current: Current | null) => {
      if (scope(current).fingerprint !== captured.fingerprint) refuse('BOT_WORK_SCOPE_MISMATCH');
    };
    const read = async <Value>(operation: () => Promise<Value>): Promise<Value> => {
      try {
        const result = await admission.withCurrent(sessionId, async (current) => {
          check(current);
          return operation();
        });
        await admission.withCurrent(sessionId, async (current) => { check(current); });
        return result;
      } catch (cause) {
        control.signal?.throwIfAborted();
        if (cause instanceof BotServiceError && cause.status === 503) throw cause;
        throw Object.assign(new BotServiceError('BOT_WORK_SOURCE_UNAVAILABLE',
          'The agent Bot result read did not complete.', 'needs-you', 503), { cause });
      }
    };
    const nativeSession = async () => {
      const { metadata, ...session } = sessionSchema.parse(await client.session.get({ sessionID: sessionId }, requestOptions));
      const { automation } = metadata.openchamber;
      if (session.id !== sessionId || session.parentID || session.location.directory !== captured.directory
        || automation.botId !== captured.botId || automation.projectId !== captured.projectId
        || automation.mainSessionId !== captured.mainSessionId) {
        return refuse('BOT_WORK_SCOPE_MISMATCH');
      }
      return session;
    };
    return {
      id: `agent:${upstream.origin}`,
      fetchActiveSessionStatuses: async () => {
        await read(nativeSession);
        return read(async () => {
          const statuses = statusesSchema.parse(await client.session.active(requestOptions));
          return Object.hasOwn(statuses, sessionId) ? { [sessionId]: activeSchema.parse(statuses[sessionId]) } : {};
        });
      },
      readSession: async (id) => {
        if (id !== sessionId) return refuse('BOT_WORK_SCOPE_MISMATCH');
        return read(nativeSession);
      },
      readMessages: async (id, query) => {
        if (id !== sessionId) return refuse('BOT_WORK_SCOPE_MISMATCH');
        const bounded = querySchema.parse(query);
        await read(nativeSession);
        return read(async () => {
          return z.object({ data: z.array(z.unknown()).max(bounded.limit) })
            .parse(await client.message.list({ sessionID: sessionId, ...bounded }, requestOptions));
        });
      },
      isSessionArchived: () => refuse('BOT_MAIN_RESULT_RECEIVER_REQUIRED'),
      sendSynthetic: async () => refuse('BOT_MAIN_RESULT_RECEIVER_REQUIRED'),
    };
  };
}
