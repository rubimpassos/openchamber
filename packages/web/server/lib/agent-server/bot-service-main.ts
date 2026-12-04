import { createBotServiceCall } from './bot-service-call.js';
import { botBoundaryError } from './bot-service-contract.js';
import { botMainRequestSchema, botMainDispatchMessageSchema } from './bot-service-main-contract.js';
import type { BotMainRequest } from './bot-service-main-contract.js';
import type { BotServiceOperation } from './bot-service-contract.js';
import type { BotUpstream, CallOptions, Project } from './bot-services.types.js';
import type { BotDefinition } from '../bots/config.js';
import type { BotMainSession } from '../bots/main-sessions.js';
import { botMainCreateSettlementSchema } from './bot-service-main-inbox-contract.js';
import type { BotMainCreateSettlement } from './bot-service-main-inbox-contract.js';
import type { DispatchSessionBackend } from '../dispatch-results/runtime.js';
import type { BotMainMigration } from '../host-install/bot-main-migration.js';
import { isString } from '../shared/guards.js';

type Options = {
  readonly readCapture: (botId: string) => Promise<BotMainRequest | null>;
  readonly resolveProject: (projectId: string) => Promise<Project | null>;
  readonly readBot: (botId: string) => Promise<BotDefinition | null>;
};
type MainOperation = Extract<BotServiceOperation, 'main-ensure' | 'main-read' | 'main-sync'>;

const authorizedCapture = async (owners: Options, botId: string) => {
  const parsed = botMainRequestSchema.safeParse(await owners.readCapture(botId));
  if (!parsed.success || parsed.data.capture.botId !== botId) throw botBoundaryError('BOT_MAIN_CAPTURE_MISMATCH', 409);
  const request = parsed.data;
  const project = await owners.resolveProject(request.projectId);
  const bot = await owners.readBot(botId);
  if (!project || project.id !== request.projectId || !bot || bot.id !== botId || !bot.enabled || !bot.projects[project.id]) {
    throw botBoundaryError('BOT_PROJECT_ACCESS_REQUIRED', 409);
  }
  return request;
};

export function createAgentBotMainSessions(upstream: BotUpstream, owners: Options) {
  const call = createBotServiceCall(upstream);
  const run = async <Operation extends MainOperation>(operation: Operation, botId: string, options?: CallOptions) => {
    return call(operation, await authorizedCapture(owners, botId), options);
  };
  return {
    ensure: (botId: string, options?: CallOptions) => run('main-ensure', botId, options),
    read: (botId: string, options?: CallOptions) => run('main-read', botId, options),
    sync: (botId: string, options?: CallOptions) => run('main-sync', botId, options),
    adopt: async (botId: string, retention: string | {
      readonly directoryDigest: string; readonly migration: BotMainMigration;
    }, options?: CallOptions) => {
      const request = await authorizedCapture(owners, botId);
      const result = await call('main-adopt', { ...request,
        ...(isString(retention) ? { directoryDigest: retention } : retention) }, options);
      await authorizedCapture(owners, botId);
      return result;
    },
  };
}

export type BotMainResultReceiver = Pick<DispatchSessionBackend, 'isSessionArchived' | 'sendSynthetic'>;

export function createAgentBotMainResultReceiver(upstream: BotUpstream, owners: Options & {
  readonly capture: BotMainRequest;
  readonly hasSourceWork: (association: {
    readonly main: BotMainRequest; readonly sourceSessionId: string;
  }) => Promise<boolean>;
}): BotMainResultReceiver {
  const captured = botMainRequestSchema.parse(owners.capture);
  const call = createBotServiceCall(upstream);
  const current = async (sessionId: string) => {
    const request = await authorizedCapture(owners, captured.capture.botId);
    if (sessionId !== captured.capture.session.sessionId || JSON.stringify(request) !== JSON.stringify(captured)) {
      throw botBoundaryError('BOT_MAIN_CAPTURE_MISMATCH', 409);
    }
    return request;
  };
  return {
    isSessionArchived: async (sessionId) => (await call('main-read', await current(sessionId))).archived,
    sendSynthetic: async (sessionId, raw) => {
      try {
        const message = botMainDispatchMessageSchema.parse(raw);
        const main = await current(sessionId);
        if (await owners.hasSourceWork({ main, sourceSessionId: message.metadata.sessionID }) !== true) {
          throw botBoundaryError('BOT_MAIN_SOURCE_WORK_REQUIRED', 409);
        }
        return await call('main-result-deliver', { ...await current(sessionId), message });
      } catch (cause) {
        throw Object.assign(botBoundaryError('BOT_MAIN_RESULT_DELIVERY_FAILED', 503), { cause });
      }
    },
  };
}

export function createAgentBotMainCreateInbox(upstream: BotUpstream, owners: Options & {
  readonly readReadySession: (botId: string) => Promise<BotMainSession | null>;
}) {
  const call = createBotServiceCall(upstream);
  const localCapture = async (botId: string) => {
    const request = await authorizedCapture(owners, botId);
    const ready = await owners.readReadySession(botId);
    if (!ready || ready.sessionId !== request.capture.session.sessionId || ready.createdAt !== request.capture.session.createdAt) {
      throw botBoundaryError('BOT_MAIN_CAPTURE_MISMATCH', 409);
    }
    return { request, ready };
  };
  const captureFor = async (botId: string) => {
    const { request, ready } = await localCapture(botId);
    const probe = await call('main-read', request);
    if (probe.archived || probe.session.directory !== ready.directory) throw botBoundaryError('BOT_MAIN_SESSION_MISMATCH', 409);
    return request;
  };
  return {
    pending: async (botId: string, options?: CallOptions) => {
      const captured = await captureFor(botId);
      const page = await call('main-create-pending', captured, options);
      if (JSON.stringify((await localCapture(botId)).request) !== JSON.stringify(captured)) throw botBoundaryError('BOT_MAIN_CAPTURE_MISMATCH', 409);
      return page;
    },
    settle: async (botId: string, raw: BotMainCreateSettlement, options?: CallOptions) => {
      const captured = await captureFor(botId);
      const settlement = botMainCreateSettlementSchema.parse(raw);
      if (JSON.stringify(settlement.request.main) !== JSON.stringify(captured)) throw botBoundaryError('BOT_MAIN_CAPTURE_MISMATCH', 409);
      return call('main-create-settle', { ...captured, settlement }, options);
    },
  };
}
