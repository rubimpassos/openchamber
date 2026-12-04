import { createBotServiceCall } from './bot-service-call.js';
import { botBoundaryError } from './bot-service-contract.js';
import { botNativeWorkTargetSchema } from './bot-service-native-work-contract.js';
import type { BotNativeWorkTarget } from './bot-service-native-work-contract.js';
import type { BotUpstream, CallOptions, Project } from './bot-services.types.js';
import type { BotDefinition } from '../bots/config.js';
import type { BotWorkSessionBinding } from '../bots/work-sessions.js';
import type { BotMainRequest } from './bot-service-main-contract.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { isAgentPayloadAllowed } from './session-boundary.js';
import { isFunction } from '../shared/guards.js';

type Current = {
  readonly bot: BotDefinition; readonly main: BotMainRequest;
  readonly setupProject: Project; readonly project: Project; readonly work: BotWorkSessionBinding;
};
export type BotNativeWorkFollowUpAdmission = {
  readonly withCurrent: <Result>(sessionId: string, operation: (current: Current) => Promise<Result>) => Promise<Result>;
  readonly isSpaceSession: (sessionId: string) => boolean;
};

export function createAgentBotNativeWorkAdmission(upstream: BotUpstream, admission: BotNativeWorkFollowUpAdmission) {
  if (!isFunction(admission?.withCurrent) || !isFunction(admission.isSpaceSession)) {
    throw new TypeError('Native work follow-up requires current owner and placement admission');
  }
  const call = createBotServiceCall(upstream);
  return Object.freeze({
    async admit(raw: BotNativeWorkTarget, options: CallOptions = {}) {
      const input = botNativeWorkTargetSchema.parse(raw);
      const currentInput = ({ bot, main, setupProject, project, work }: Current) => {
        options.signal?.throwIfAborted();
        if (!bot.enabled || bot.isolated || !Object.hasOwn(bot.projects, project.id)
          || !Object.hasOwn(bot.projects, setupProject.id)) throw botBoundaryError('BOT_PROJECT_ACCESS_REQUIRED', 403);
        if (!work.agent || work.space || work.role !== 'work'
          || main.capture.botId !== bot.id || work.botId !== bot.id
          || main.projectId !== setupProject.id || work.projectId !== project.id
          || work.sessionId !== input.sessionId || work.directory !== input.directory
          || work.agent.projectDirectory !== project.path
          || work.mainSessionId !== main.capture.session.sessionId || work.parentSessionId !== work.mainSessionId
          || work.mainSessionId === work.sessionId
          || !isAgentPayloadAllowed({ ...work, projectDirectory: project.path }, admission.isSpaceSession)
          || !isAgentPayloadAllowed({ directory: setupProject.path, sessionId: work.mainSessionId }, admission.isSpaceSession)) {
          throw botBoundaryError('BOT_WORK_SCOPE_MISMATCH', 409);
        }
        return { ...input, main, projectId: project.id,
          setupProjectRegistration: digestMutationInput({ id: setupProject.id, path: setupProject.path }),
          projectRegistration: digestMutationInput({ id: project.id, path: project.path }) };
      };
      const admitted = await admission.withCurrent(input.sessionId, async (current) => {
        const request = currentInput(current);
        return { result: await call('native-work-admit', request, options), digest: digestMutationInput(request) };
      });
      await admission.withCurrent(input.sessionId, async (current) => {
        if (digestMutationInput(currentInput(current)) !== admitted.digest) {
          throw botBoundaryError('BOT_WORK_SCOPE_MISMATCH', 409);
        }
      });
      return admitted.result;
    },
  });
}
