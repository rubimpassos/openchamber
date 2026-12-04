import { z } from 'zod';
import { createBotAdapterState } from './adapter-state.js';
import { BotServiceError } from './services/contracts.js';
import { OpenChamberControlError } from '../openchamber-control/error.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { botMainCreateFailureSchema, botMainCreateInboxSchemas, botMainCreateReplySchema, botMainCreateSettlementSchema } from '../agent-server/bot-service-main-inbox-contract.js';
import type { BotMainCreatePending, BotMainCreateRequest, BotMainCreateResult, BotMainCreateSettlement } from '../agent-server/bot-service-main-inbox-contract.js';
import type { Project, CallOptions } from '../agent-server/bot-services.types.js';
import type { BotDefinition } from './config.js';
import type { createOwnerBotMainSessions } from './owner-main-sessions.js';
import { isFunction } from '../shared/guards.js';

const receiptSchema = z.discriminatedUnion('state', [
  botMainCreateInboxSchemas.receiptSchema.options[0],
  botMainCreateSettlementSchema.safeExtend({ state: z.literal('settled'), acknowledged: z.boolean() }),
]);
const failureSchema = botMainCreateFailureSchema.strip();
const unknownReply = {
  ok: false, error: { code: 'BOT_MAIN_CREATE_OUTCOME_UNKNOWN', status: 409, state: 'outcome-unknown' },
} as const;
const PAGES_PER_PULL = 16;
type Options = {
  readonly dataDir: string;
  readonly mains: Pick<ReturnType<typeof createOwnerBotMainSessions>, 'inbox' | 'readyCaptures' | 'withCurrent'>;
  readonly readBot: (botId: string) => Promise<BotDefinition | null>;
  readonly listProjects: () => Promise<readonly Project[]>;
  readonly create: (admission: {
    readonly request: BotMainCreateRequest;
    readonly bot: BotDefinition;
    readonly project: Project;
  }, options: CallOptions) => Promise<BotMainCreateResult>;
};
const keyFor = ({ request }: BotMainCreatePending) => ({ sessionId: request.sessionId, callId: request.callId });

export function createOwnerBotMainCreate(options: Options) {
  if (!isFunction(options.create)) throw new TypeError('Bot main creation requires a native creation owner.');
  const receipts = createBotAdapterState({ dataDir: options.dataDir, name: 'main-create-receipts', schema: receiptSchema });
  const deliver = (entry: BotMainCreatePending, call: CallOptions) => receipts.own(keyFor(entry), async () => {
    call.signal?.throwIfAborted();
    const key = keyFor(entry);
    let receipt = await receipts.read(key);
    if (receipt && (receipt.id !== entry.id || digestMutationInput(receipt.request) !== digestMutationInput(entry.request))) {
      throw new BotServiceError('BOT_MAIN_CREATE_CHANGED', 'The main create call changed its captured input.');
    }
    if (!receipt) {
      receipt = await options.mains.withCurrent(entry.request.main, async () => {
        await receipts.write(key, { ...entry, state: 'dispatching' });
        let reply: z.output<typeof botMainCreateReplySchema>;
        try {
          call.signal?.throwIfAborted();
          const botId = entry.request.main.capture.botId;
          const bot = await options.readBot(botId);
          const projectId = entry.request.parameters.projectId;
          const registered = await options.listProjects();
          const projects = registered.filter((project) => project.id === projectId);
          const project = projects.length === 1 ? projects[0] : undefined;
          const setupId = entry.request.main.projectId;
          if (!bot || bot.id !== botId || !bot.enabled || !Object.hasOwn(bot.projects, projectId) || !project
            || !Object.hasOwn(bot.projects, setupId) || registered.filter((entry) => entry.id === setupId).length !== 1) {
            throw new BotServiceError('BOT_PROJECT_ACCESS_REQUIRED', 'The bot needs access to the registered work project.', 'refused', 403);
          }
          call.signal?.throwIfAborted();
          const result = await options.create({ request: structuredClone(entry.request), bot, project }, call);
          reply = botMainCreateSettlementSchema.parse({ ...entry, reply: { ok: true, result } }).reply;
        } catch (error) {
          const failure = failureSchema.safeParse(error instanceof OpenChamberControlError ? {
            code: error.code, status: error.statusCode,
            state: error.partial !== undefined || error.sessionId !== undefined ? 'outcome-unknown' : 'needs-you',
          } : error);
          reply = failure.success ? { ok: false, error: failure.data } : unknownReply;
        }
        return receipts.write(key, { ...entry, state: 'settled', acknowledged: false, reply });
      });
    }
    let settlement: BotMainCreateSettlement;
    switch (receipt.state) {
      case 'dispatching':
        settlement = botMainCreateSettlementSchema.parse({ id: receipt.id, request: receipt.request, reply: unknownReply });
        await receipts.write(key, { ...settlement, state: 'settled', acknowledged: false });
        break;
      case 'settled':
        if (receipt.acknowledged) return;
        settlement = { id: receipt.id, request: receipt.request, reply: receipt.reply };
        break;
      default: return receipt satisfies never;
    }
    await options.mains.withCurrent(entry.request.main, async () => {
      call.signal?.throwIfAborted();
      await options.mains.inbox.settle(entry.request.main.capture.botId, settlement, call);
      await receipts.write(key, { ...settlement, state: 'settled', acknowledged: true });
    });
  });
  const pull = async (botId: string, call: CallOptions = {}) => {
    call.signal?.throwIfAborted();
    const current = (await options.mains.readyCaptures()).find((capture) => capture.capture.botId === botId);
    if (!current) throw new BotServiceError('BOT_MAIN_CAPTURE_MISMATCH', 'The bot has no current ready main.');
    let page = await options.mains.inbox.pending(botId, call);
    const retained = (await receipts.list()).filter((receipt) =>
      digestMutationInput(receipt.request.main) === digestMutationInput(current)
      && (receipt.state === 'dispatching' || !receipt.acknowledged));
    const seen = new Set<string>();
    for (let index = 0; index < PAGES_PER_PULL; index++) {
      if (index > 0) page = await options.mains.inbox.pending(botId, call);
      const progress = page.requests.some(({ id }) => !seen.has(id));
      const failures: unknown[] = [];
      for (const entry of [...(index === 0 ? retained : []), ...page.requests]) {
        try { await deliver(entry, call); }
        catch (error) { failures.push(error); }
      }
      if (failures.length) throw new AggregateError(failures, 'Some main create calls remain unsettled.');
      if (page.requests.length === 0) return { reschedule: false };
      if (!progress) throw new BotServiceError('BOT_MAIN_CREATE_NO_PROGRESS', 'The inbox repeated an acknowledged page.', 'needs-you', 503);
      for (const { id } of page.requests) seen.add(id);
    }
    return { reschedule: true };
  };
  return {
    pull,
    recover: async (call: CallOptions = {}) => {
      const failures: unknown[] = [];
      let reschedule = false;
      for (const capture of await options.mains.readyCaptures()) {
        try { if ((await pull(capture.capture.botId, call)).reschedule) reschedule = true; }
        catch (error) { failures.push(error); }
      }
      if (failures.length) throw new AggregateError(failures, 'Some current mains could not recover their create calls.');
      return { reschedule };
    },
  };
}
