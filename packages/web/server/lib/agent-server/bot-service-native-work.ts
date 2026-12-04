import { createBotServiceCall } from './bot-service-call.js';
import { botBoundaryError } from './bot-service-contract.js';
import { botNativeWorkAllocationSchema } from './bot-service-native-work-contract.js';
import type { BotNativeWorkAllocation, BotNativeWorkCreated } from './bot-service-native-work-contract.js';
import type { BotUpstream, CallOptions, Project } from './bot-services.types.js';
import type { BotDefinition } from '../bots/config.js';
import type { BotWorkSessionBinding } from '../bots/work-sessions.js';
import type { BotMainRequest } from './bot-service-main-contract.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { isAgentPayloadAllowed } from './session-boundary.js';
import { isFunction } from '../shared/guards.js';

export type BotNativeWorkAdmission = {
  readonly withCurrent: <Result>(input: BotNativeWorkAllocation, operation: (current: {
    readonly bot: BotDefinition; readonly main: BotMainRequest;
    readonly project: Project; readonly work: BotWorkSessionBinding;
  }) => Promise<Result>) => Promise<Result>;
  readonly isSpaceSession: (sessionId: string) => boolean;
};

export function createAgentBotNativeWork(upstream: BotUpstream, admission: BotNativeWorkAdmission) {
  if (!isFunction(admission?.withCurrent) || !isFunction(admission.isSpaceSession)) {
    throw new TypeError('Native work creation requires current owner and placement admission');
  }
  const call = createBotServiceCall(upstream);
  return Object.freeze({
    create(raw: BotNativeWorkAllocation, options: CallOptions = {}): Promise<BotNativeWorkCreated> {
      const input = botNativeWorkAllocationSchema.parse(raw);
      return admission.withCurrent(input, async ({ bot, main, project, work }) => {
        options.signal?.throwIfAborted();
        if (bot.id !== input.owner.botId || !bot.enabled || bot.isolated
          || !Object.hasOwn(bot.projects, project.id) || !Object.hasOwn(bot.projects, main.projectId)) {
          throw botBoundaryError('BOT_PROJECT_ACCESS_REQUIRED', 403);
        }
        if (digestMutationInput(main) !== digestMutationInput(input.request.main)
          || project.id !== input.request.parameters.projectId || work.projectId !== project.id
          || work.botId !== bot.id || work.sessionId !== input.owner.sessionId || work.role !== 'work'
          || work.mainSessionId !== input.request.sessionId || work.parentSessionId !== input.request.sessionId
          || work.space || work.directory !== project.path
          || !isAgentPayloadAllowed({ directory: project.path, sessionId: work.sessionId }, admission.isSpaceSession)) {
          throw botBoundaryError('BOT_WORK_SCOPE_MISMATCH', 409);
        }
        const result = await call('native-work-create', {
          ...input, projectRegistration: digestMutationInput({ id: project.id, path: project.path }),
        }, options);
        if (!isAgentPayloadAllowed({ directory: result.directory })) throw botBoundaryError('BOT_EXECUTION_UNRELATED_REPLY');
        return result;
      });
    },
  });
}
