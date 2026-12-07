import { z } from 'zod';
import { createBotAdapterState } from './adapter-state.js';
import { BotServiceError } from './services/contracts.js';
import { createAgentBotNativeWork } from '../agent-server/bot-service-native-work.js';
import { botNativeWorkAllocationSchema } from '../agent-server/bot-service-native-work-contract.js';
import { registeredTransferDirectorySchema } from '../agent-server/registered-transfer-project.js';
import type { BotNativeWorkAdmission } from '../agent-server/bot-service-native-work.js';
import type { BotMainCreateRequest } from '../agent-server/bot-service-main-inbox-contract.js';
import type { BotUpstream, CallOptions, Project } from '../agent-server/bot-services.types.js';
import type { BotDefinition } from './config.js';
import type { BotWorkSessionBinding } from './work-sessions.js';

const allocationSchema = z.object({
  allocation: botNativeWorkAllocationSchema,
  project: z.object({ id: z.string().min(1), path: registeredTransferDirectorySchema }).strict(),
}).strict();
type Scope = {
  readonly request: BotMainCreateRequest;
  readonly project: Project;
  readonly sessionId: string;
  readonly assertCurrent: () => Promise<{ readonly bot: BotDefinition; readonly project: Project }>;
};
type Transport = {
  readonly upstream: BotUpstream;
  readonly isSpaceSession: BotNativeWorkAdmission['isSpaceSession'];
};
type Bindings = Pick<ReturnType<typeof createBotAdapterState<BotWorkSessionBinding>>, 'own' | 'read' | 'write'>;

export function createSplitAgentWorkCreate(options: { readonly dataDir: string; readonly bindings: Bindings }) {
  const allocations = createBotAdapterState({
    dataDir: options.dataDir, name: 'work-session-agent-allocations', schema: allocationSchema,
  });
  return (scope: Scope, transport: Transport, control: CallOptions) => {
    const { request, project, sessionId, assertCurrent } = scope;
    const key = { sessionId };
    return options.bindings.own(key, async () => {
      control.signal?.throwIfAborted();
      await assertCurrent();
      if (await allocations.read(key) || await options.bindings.read(key)) {
        throw new BotServiceError('BOT_WORK_CREATE_OUTCOME_UNKNOWN', 'The work allocation was already attempted.', 'outcome-unknown', 409);
      }
      const allocation = botNativeWorkAllocationSchema.parse({
        request, owner: { kind: 'native-session', botId: request.main.capture.botId, sessionId },
      });
      await allocations.write(key, { allocation, project: { id: project.id, path: project.path } });
      const association = {
        sessionId, botId: allocation.owner.botId, projectId: project.id,
        mainSessionId: request.sessionId, parentSessionId: request.sessionId, role: 'work' as const,
      };
      const native = createAgentBotNativeWork(transport.upstream, {
        isSpaceSession: transport.isSpaceSession,
        withCurrent: async (_input, operation) => {
          const current = await assertCurrent();
          return operation({ ...current, main: request.main,
            work: { ...association, directory: project.path } });
        },
      });
      let result;
      try {
        result = await native.create(allocation, control);
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'agent_project_unregistered') {
          throw new BotServiceError('BOT_PROJECT_ACCESS_REQUIRED', 'The agent project is no longer registered.', 'refused', 403);
        }
        throw error;
      }
      try {
        control.signal?.throwIfAborted();
        await assertCurrent();
        if (transport.isSpaceSession(sessionId)) {
          throw new BotServiceError('BOT_WORK_SCOPE_MISMATCH', 'The work now belongs to a Space.', 'outcome-unknown', 409);
        }
        await options.bindings.write(key, { ...association, directory: result.directory,
          agent: { projectDirectory: project.path } });
      } catch (cause) {
        throw Object.assign(new BotServiceError('BOT_WORK_CREATE_OUTCOME_UNKNOWN',
          'The agent created work but its owner binding was not confirmed.', 'outcome-unknown', 409), { cause });
      }
      return result;
    });
  };
}
