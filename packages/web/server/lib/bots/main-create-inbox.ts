import { createBotIsolatedInbox } from './isolated-tools.js';
import { createBotMainExecutionAccess } from './agent-execution-main.js';
import type { createBotExecutionOwner } from './agent-execution-owner.js';
import { botMainCreateCallerSchema, botMainCreateParametersSchema, botMainCreateInboxSchemas,
  botMainCreatePageSchema, botMainCreateSettlementSchema, botMainCreateResultSchema } from '../agent-server/bot-service-main-inbox-contract.js';
import type { BotMainCreateCaller, BotMainCreatePending, BotMainCreateSettlement } from '../agent-server/bot-service-main-inbox-contract.js';
import type { BotMainRequest } from '../agent-server/bot-service-main-contract.js';
import { BotServiceError } from './services/contracts.js';
import { BOT_SERVICE_BYTES, botBoundaryError, botRequestAssociation } from '../agent-server/bot-service-contract.js';

export function createBotMainCreateInbox(owner: ReturnType<typeof createBotExecutionOwner>, options: {
  readonly onPending: (event: { readonly sessionId: string; readonly requestId: string }) => void | Promise<void>;
}) {
  const main = createBotMainExecutionAccess(owner);
  const inbox = createBotIsolatedInbox({ dataDir: owner.deps.dataDir, onPending: options.onPending,
    name: 'main-create-inbox', schemas: botMainCreateInboxSchemas });
  const assertMain = async (input: BotMainRequest) => {
    if ((await main.read(input)).archived) throw new BotServiceError('BOT_MAIN_SESSION_ARCHIVED', 'The main chat is archived.');
  };
  return {
    request: async (caller: BotMainCreateCaller, rawParameters: unknown, options?: { readonly signal?: AbortSignal | undefined }) => {
      const identity = botMainCreateCallerSchema.parse(caller);
      const parameters = botMainCreateParametersSchema.parse(rawParameters);
      const capture = await main.caller(identity.sessionId, options);
      await main.authorize({ ...capture, projectId: parameters.projectId });
      return botMainCreateResultSchema.parse(await inbox.request({ ...identity, main: capture, parameters }, options));
    },
    pending: async (input: BotMainRequest) => {
      await assertMain(input);
      const page = await inbox.pending(input.capture.session.sessionId);
      const selected: BotMainCreatePending[] = [];
      let bytes = Buffer.byteLength(JSON.stringify({
        association: botRequestAssociation('main-create-pending', input), result: { requests: [] },
      }));
      for (const entry of page.requests.slice(0, 100)) {
        const size = Buffer.byteLength(JSON.stringify(entry)) + (selected.length ? 1 : 0);
        if (bytes + size > BOT_SERVICE_BYTES) {
          if (selected.length === 0) throw botBoundaryError('BOT_EXECUTION_RESPONSE_TOO_LARGE');
          break;
        }
        selected.push(entry);
        bytes += size;
      }
      const parsed = botMainCreatePageSchema.parse({ requests: selected });
      if (parsed.requests.some(({ request }) => JSON.stringify(request.main) !== JSON.stringify(input))) {
        throw new BotServiceError('BOT_MAIN_CAPTURE_MISMATCH', 'The pending create belongs to another main capture.');
      }
      return parsed;
    },
    settle: async (input: BotMainRequest, raw: BotMainCreateSettlement) => {
      await assertMain(input);
      const settlement = botMainCreateSettlementSchema.parse(raw);
      if (JSON.stringify(settlement.request.main) !== JSON.stringify(input)) {
        throw new BotServiceError('BOT_MAIN_CAPTURE_MISMATCH', 'The create settlement belongs to another main capture.');
      }
      return inbox.settle(settlement);
    },
  };
}
