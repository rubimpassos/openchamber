import path from 'node:path';
import { z } from 'zod';
import { createDispatchResultsRuntime } from '../dispatch-results/runtime.js';
import type { DispatchResultReceiver, DispatchSessionBackend } from '../dispatch-results/runtime.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { BotServiceError } from './services/contracts.js';
import type { BotWorkSessionBinding, createBotWorkSessions } from './work-sessions.js';
import type { createSplitBotOwner } from './split-owner.js';
import { isAgentPayloadAllowed } from '../agent-server/session-boundary.js';
import { operatorChildMetadata } from '../openchamber-sessions/create-session.js';
import { BotSpaceHttpError } from './isolated-transport.js';

type OwnerOptions = Parameters<typeof createSplitBotOwner>[0];
export type SplitBotResultOwners = Pick<OwnerOptions, 'readBot' | 'listProjects'> & {
  readonly isSpaceSession: OwnerOptions['isSpaceSession'];
  readonly work: Pick<ReturnType<typeof createBotWorkSessions>, 'read' | 'dispatchBackend' | 'dispatchResultBackend'>;
  readonly main: Pick<ReturnType<typeof createSplitBotOwner>, 'mainFor' | 'receiverFor' | 'agentResultSource'>;
  readonly admitWorkWake: (sessionId: string) => Promise<boolean>;
};
const sourceSessionSchema = z.object({
  id: z.string().min(1), title: z.string().optional(),
  location: z.object({ directory: z.string().min(1) }),
  parentID: z.string().nullish(),
  time: z.object({ archived: z.number().nullish() }).optional(),
});
const refuse = (code: string): never => {
  throw new BotServiceError(code, 'The captured Bot result authority is unavailable.', 'needs-you', 503);
};

export function createSplitBotResults(options: SplitBotResultOwners & { readonly dataDir: string }) {
  const nativeSession = async (backend: DispatchSessionBackend, binding: BotWorkSessionBinding) => {
    const session = sourceSessionSchema.parse(await backend.readSession(binding.sessionId));
    if (session.id !== binding.sessionId || session.location.directory !== binding.directory || session.parentID) {
      return refuse('BOT_WORK_SCOPE_MISMATCH');
    }
    return session;
  };
  const sourceFor = async (sessionId: string, receiving = false) => {
    const binding = await options.work.read(sessionId);
    if (!binding || binding.sessionId !== sessionId) return refuse('BOT_WORK_SOURCE_UNAVAILABLE');
    let root = binding;
    switch (binding.role) {
      case 'work':
        if (binding.parentSessionId !== binding.mainSessionId) return refuse('BOT_WORK_SOURCE_UNAVAILABLE');
        break;
      case 'auxiliary': {
        const parent = await options.work.read(binding.parentSessionId);
        if (!binding.space || binding.agent || !parent?.space || parent.agent || parent.role !== 'work'
          || parent.sessionId !== binding.parentSessionId || parent.sessionId === sessionId
          || parent.parentSessionId !== parent.mainSessionId || parent.space.rootSessionId !== parent.sessionId
          || binding.space.rootSessionId !== parent.sessionId || parent.botId !== binding.botId
          || parent.mainSessionId !== binding.mainSessionId || parent.projectId !== binding.projectId
          || parent.directory !== binding.directory
          || digestMutationInput(parent.space) !== digestMutationInput(binding.space)) return refuse('BOT_WORK_SCOPE_MISMATCH');
        root = parent;
        break;
      }
      default: binding.role satisfies never; return refuse('BOT_WORK_SOURCE_UNAVAILABLE');
    }
    const main = await options.main.mainFor(binding.mainSessionId);
    if (!main || main.botId !== binding.botId) return refuse('BOT_MAIN_CAPTURE_MISMATCH');
    const bot = await options.readBot(binding.botId);
    const projects = (await options.listProjects()).filter((project) => project.id === binding.projectId);
    if (!bot || bot.id !== binding.botId || !bot.enabled
      || !Object.hasOwn(bot.projects, binding.projectId) || projects.length !== 1) return refuse('BOT_PROJECT_ACCESS_REQUIRED');
    if (binding.agent) {
      if (binding.space || bot.isolated || projects[0]?.path !== binding.agent.projectDirectory
        || options.isSpaceSession(binding.mainSessionId) || !isAgentPayloadAllowed(binding, options.isSpaceSession)) {
        return refuse('BOT_WORK_SCOPE_MISMATCH');
      }
      if (!options.main.agentResultSource) return refuse('BOT_WORK_SOURCE_UNAVAILABLE');
      return { binding, root, backend: null, native: null };
    }
    if (!binding.space || binding.space.rootSessionId !== root.sessionId) return refuse('BOT_WORK_SOURCE_UNAVAILABLE');
    if (!bot.isolated || projects[0]?.path !== binding.space.hostDirectory) return refuse('BOT_PROJECT_ACCESS_REQUIRED');
    const backend = receiving || binding.role === 'auxiliary'
      ? await options.work.dispatchResultBackend(sessionId) : await options.work.dispatchBackend(sessionId);
    if (!backend || backend.id !== binding.space.spaceId) return refuse('BOT_WORK_SOURCE_UNAVAILABLE');
    if (binding.role === 'auxiliary') await nativeSession(backend, root);
    const native = binding.role === 'auxiliary' ? await nativeSession(backend, binding) : null;
    return { binding, root, backend, native };
  };
  const mainReceiverFor = async (sessionId: string) => {
    if (!await options.main.mainFor(sessionId)) return refuse('BOT_MAIN_CAPTURE_MISMATCH');
    return options.main.receiverFor(sessionId);
  };
  const workReceiverFor = async (sessionId: string) => {
    const source = await sourceFor(sessionId, true);
    if (source.binding.role !== 'work' || !source.binding.space || !source.backend) return refuse('BOT_WORK_SCOPE_MISMATCH');
    return { ...source, backend: source.backend, session: await nativeSession(source.backend, source.binding) };
  };
  const resolveSessionBackend = async (sessionId: string): Promise<DispatchSessionBackend> => {
    const captured = await sourceFor(sessionId);
    if (!captured.backend) {
      const source = options.main.agentResultSource;
      if (!source) return refuse('BOT_WORK_SOURCE_UNAVAILABLE');
      return source(sessionId);
    }
    const fingerprint = digestMutationInput({ binding: captured.binding, root: captured.root });
    const withSource = async <Value>(operation: (backend: DispatchSessionBackend) => Promise<Value>) => {
      const current = await sourceFor(sessionId);
      if (!current.backend || digestMutationInput({ binding: current.binding, root: current.root }) !== fingerprint) return refuse('BOT_WORK_SCOPE_MISMATCH');
      return operation(current.backend);
    };
    return {
      id: captured.backend.id,
      fetchActiveSessionStatuses: () => withSource((backend) => backend.fetchActiveSessionStatuses()),
      readSession: (id) => {
        if (id !== sessionId) return refuse('BOT_WORK_SCOPE_MISMATCH');
        return withSource(async (backend) => {
          const session = await nativeSession(backend, captured.binding);
          return captured.binding.role === 'auxiliary'
            ? { ...session, metadata: { openchamber: operatorChildMetadata(captured.binding.parentSessionId) } } : session;
        });
      },
      readMessages: (id, query) => {
        if (id !== sessionId) return refuse('BOT_WORK_SCOPE_MISMATCH');
        return withSource((backend) => backend.readMessages(id, query));
      },
      isSessionArchived: () => refuse('BOT_MAIN_RESULT_RECEIVER_REQUIRED'),
      sendSynthetic: () => refuse('BOT_MAIN_RESULT_RECEIVER_REQUIRED'),
    };
  };
  const resolveResultReceiver = async (sessionId: string): Promise<DispatchResultReceiver> => {
    const work = await options.work.read(sessionId);
    if (work) {
      const captured = await workReceiverFor(sessionId);
      const fingerprint = digestMutationInput(captured.binding);
      return {
        isSessionArchived: async (id) => {
          if (id !== sessionId) return refuse('BOT_WORK_SCOPE_MISMATCH');
          const current = await workReceiverFor(id);
          if (digestMutationInput(current.binding) !== fingerprint) return refuse('BOT_WORK_SCOPE_MISMATCH');
          return Boolean(current.session.time?.archived);
        },
        sendSynthetic: async (id, message) => {
          try {
            if (id !== sessionId) return refuse('BOT_WORK_SCOPE_MISMATCH');
            const current = async () => {
              const source = await sourceFor(message.metadata.sessionID);
              const receiver = await workReceiverFor(id);
              if (source.binding.role !== 'auxiliary' || source.binding.parentSessionId !== id
                || source.native?.time?.archived
                || digestMutationInput(source.root) !== fingerprint
                || digestMutationInput(receiver.binding) !== fingerprint) return refuse('BOT_WORK_SCOPE_MISMATCH');
              return receiver;
            };
            let receiver = await current();
            if (message.resume) {
              await options.admitWorkWake(id);
              receiver = await current();
              if (receiver.session.time?.archived) return refuse('BOT_WORK_ARCHIVED');
            }
            try {
              return await receiver.backend.sendSynthetic(id, message);
            } catch (error) {
              if (error instanceof Error && error.cause instanceof BotSpaceHttpError
                && error.cause.response.status === 409) return;
              throw error;
            }
          } catch (error) {
            if (error instanceof BotServiceError && error.status === 503) throw error;
            throw Object.assign(new BotServiceError('BOT_WORK_RESULT_DELIVERY_FAILED',
              'The captured work result delivery is unavailable.', 'needs-you', 503), { cause: error });
          }
        },
      };
    }
    await mainReceiverFor(sessionId);
    return {
      isSessionArchived: async (id) => {
        if (id !== sessionId) return refuse('BOT_MAIN_CAPTURE_MISMATCH');
        return (await mainReceiverFor(id)).isSessionArchived(id);
      },
      sendSynthetic: async (id, message) => {
        if (id !== sessionId) return refuse('BOT_MAIN_CAPTURE_MISMATCH');
        const { binding } = await sourceFor(message.metadata.sessionID);
        if (binding.role !== 'work' || binding.parentSessionId !== id) {
          return refuse('BOT_MAIN_SOURCE_WORK_REQUIRED');
        }
        return (await mainReceiverFor(id)).sendSynthetic(id, message);
      },
    };
  };
  const runtime = createDispatchResultsRuntime({
    dataDir: path.join(options.dataDir, 'bots', 'split-results'),
    resolveSessionBackend, resolveResultReceiver,
    beforeWake: async (sessionId) => {
      if (await options.work.read(sessionId)) {
        if ((await workReceiverFor(sessionId)).session.time?.archived) return refuse('BOT_WORK_ARCHIVED');
      } else if (await (await mainReceiverFor(sessionId)).isSessionArchived(sessionId)) return refuse('BOT_MAIN_SESSION_ARCHIVED');
    },
    globalEventHub: {
      subscribeEvent: () => refuse('BOT_RESULT_SUBSCRIPTION_OWNER_REQUIRED'),
      subscribeStatus: () => refuse('BOT_RESULT_SUBSCRIPTION_OWNER_REQUIRED'),
    },
    buildOpenCodeUrl: () => refuse('BOT_WORK_SOURCE_UNAVAILABLE'),
    getOpenCodeAuthHeaders: () => refuse('BOT_WORK_SOURCE_UNAVAILABLE'),
  });
  return {
    load: runtime.load, processPayload: runtime.processPayload, reconcile: runtime.reconcile,
    stop: runtime.stop, pending: runtime.pending, flush: runtime.flush,
    register: async (entry: Parameters<typeof runtime.register>[0]) => {
      const { binding } = await sourceFor(entry.sessionId);
      if (binding.parentSessionId !== entry.parentSessionId) return refuse('BOT_MAIN_SOURCE_WORK_REQUIRED');
      await (await resolveResultReceiver(entry.parentSessionId)).isSessionArchived(entry.parentSessionId);
      return runtime.register(entry);
    },
  };
}
