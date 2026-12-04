import { z } from 'zod';
import { createBotAdapterState } from './adapter-state.js';
import { allocateBotMainSession, botLocalMainRecordSchema } from './main-sessions.js';
import type { BotMainAllocation, BotMainSession } from './main-sessions.js';
import type { BotDefinition } from './config.js';
import { BotServiceError } from './services/contracts.js';
import { createAgentBotMainSessions, createAgentBotMainCreateInbox } from '../agent-server/bot-service-main.js';
import { BOT_MAIN_OPERATIONS, botMainMigrationSchema, botMainRequestSchema } from '../agent-server/bot-service-main-contract.js';
import type { BotUpstream, Project } from '../agent-server/bot-services.types.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import type { BotMainRequest } from '../agent-server/bot-service-main-contract.js';

const base = z.object({ version: z.literal(1), request: botMainRequestSchema }).strict();
const allocating = base.extend({ state: z.literal('allocating') }).strict();
const ready = base.extend({ state: z.literal('ready'), session: BOT_MAIN_OPERATIONS['main-ensure'].reply }).strict()
  .refine((record) => record.session.sessionId === record.request.capture.session.sessionId
    && record.session.createdAt === record.request.capture.session.createdAt);
const recordSchema = z.discriminatedUnion('state', [allocating, ready]);
type Record = z.output<typeof recordSchema>;
const storedRecordSchema = z.union([recordSchema, botLocalMainRecordSchema]);
type StoredRecord = z.output<typeof storedRecordSchema>;
type Options = {
  readonly dataDir: string;
  readonly upstream: BotUpstream;
  readonly readBot: (botId: string) => Promise<BotDefinition | null>;
  readonly listProjects: () => Promise<readonly Project[]>;
  readonly select: (projectId: string, bot: BotDefinition) => Promise<BotMainAllocation['selection']>;
  readonly now?: () => number;
};
const currentSession = (record: StoredRecord | null): BotMainSession | null => {
  if (!record || !('version' in record)) return null;
  switch (record.state) {
    case 'allocating': return null;
    case 'ready': return record.session;
    default: return record satisfies never;
  }
};
const assertAddress = (actual: BotMainSession, expected: BotMainSession) => {
  if (actual.sessionId !== expected.sessionId || actual.createdAt !== expected.createdAt || actual.directory !== expected.directory) {
    throw new BotServiceError('BOT_MAIN_SESSION_MISMATCH', 'The bot main chat address does not match its owner record.');
  }
};

export function createOwnerBotMainSessions({ dataDir, upstream, readBot, listProjects, select, now = Date.now }: Options) {
  const records = createBotAdapterState({ dataDir, name: 'main-sessions', schema: storedRecordSchema });
  const migrations = createBotAdapterState({ dataDir, name: 'main-migrations', schema: botMainMigrationSchema });
  const load = async (botId: string) => {
    const record = await records.read({ botId });
    if (record && ('version' in record ? record.request.capture.botId : record.capture.botId) !== botId) {
      throw new BotServiceError('BOT_MAIN_CAPTURE_MISMATCH', 'The bot main capture belongs to another bot.');
    }
    return record;
  };
  const resolveProject = async (projectId: string) => {
    const matches = (await listProjects()).filter((project) => project.id === projectId);
    return matches.length === 1 ? matches[0] ?? null : null;
  };
  const owners = {
    readCapture: async (botId: string) => {
      const record = await load(botId);
      return record && 'version' in record ? record.request : null;
    }, resolveProject, readBot,
  };
  const execution = createAgentBotMainSessions(upstream, owners);
  const inbox = createAgentBotMainCreateInbox(upstream, { ...owners,
    readReadySession: async (botId) => currentSession(await load(botId)),
  });
  const projectFor = async (botId: string) => {
    const bot = await readBot(botId);
    const project = bot && (await listProjects()).find((entry) => bot.projects[entry.id]);
    if (!bot || bot.id !== botId || !bot.enabled || !project || !await resolveProject(project.id)) {
      throw new BotServiceError('BOT_PROJECT_ACCESS_REQUIRED', 'Give the bot access to a registered project first.');
    }
    return { bot, project };
  };
  const allocate = async (botId: string, previous: Record | null) => {
    const { bot, project } = await projectFor(botId);
    const selection = await select(project.id, bot);
    const createdAt = previous ? Math.max(now(), previous.request.capture.session.createdAt + 1) : now();
    const record = allocating.parse({ version: 1, state: 'allocating', request: {
      projectId: project.id, capture: allocateBotMainSession(botId, { selection, title: bot.name }, createdAt),
    } });
    await records.write({ botId }, record);
    return record;
  };
  return {
    inbox,
    readyCaptures: async () => (await records.list()).flatMap((record) => 'version' in record && currentSession(record) ? [record.request] : []),
    withCurrent: <Result>(request: BotMainRequest, operation: () => Promise<Result>) =>
      records.own({ botId: request.capture.botId }, async () => {
        const record = await load(request.capture.botId);
        if (!record || !('version' in record) || !currentSession(record) || digestMutationInput(record.request) !== digestMutationInput(request)) {
          throw new BotServiceError('BOT_MAIN_CAPTURE_MISMATCH', 'The bot main capture is no longer current.');
        }
        return operation();
      }),
    ensure: (botId: string) => records.own({ botId }, async () => {
      const previous = await load(botId);
      if (previous && !('version' in previous)) {
        if (previous.state !== 'ready') {
          throw new BotServiceError('BOT_MAIN_RETAINED_NOT_READY', 'The retained bot main allocation is not ready for adoption.');
        }
        const { project } = await projectFor(botId);
        const { directory, ...session } = previous.capture.session;
        const migration = await migrations.read({ botId });
        if (migration && digestMutationInput(migration.record) !== digestMutationInput(previous)) {
          throw new BotServiceError('BOT_MAIN_CAPTURE_MISMATCH', 'The retained main migration belongs to another ready capture.');
        }
        const request = botMainRequestSchema.parse({ projectId: project.id, capture: { ...previous.capture, session } });
        const retained = createAgentBotMainSessions(upstream, { ...owners, readCapture: async () => request });
        const adopted = await retained.adopt(botId, migration ? { directoryDigest: digestMutationInput(directory), migration } : digestMutationInput(directory));
        assertAddress(adopted, { ...previous.capture.session, directory: migration?.destination ?? directory });
        await records.write({ botId }, ready.parse({ version: 1, state: 'ready', request, session: adopted }));
        return adopted;
      }
      let allocation: z.output<typeof allocating>;
      if (previous) {
        switch (previous.state) {
          case 'allocating':
            allocation = previous;
            break;
          case 'ready': {
            const probe = await execution.read(botId);
            assertAddress(probe.session, previous.session);
            if (!probe.archived) {
              assertAddress(await execution.sync(botId), previous.session);
              return previous.session;
            }
            allocation = await allocate(botId, previous);
            break;
          }
          default: return previous satisfies never;
        }
      } else allocation = await allocate(botId, null);
      const session = await execution.ensure(botId);
      const committed = ready.parse({ ...allocation, state: 'ready', session });
      await records.write({ botId }, committed);
      return committed.session;
    }),
    read: async (botId: string) => currentSession(await load(botId)),
    botFor: async (sessionId: string) => {
      for (const record of await records.list()) {
        if ('version' in record && currentSession(record)?.sessionId === sessionId) return record.request.capture.botId;
      }
      return null;
    },
  };
}
