import { createSplitBotOwner } from './split-owner.js';
import type { createDispatchResultsRuntime } from '../dispatch-results/runtime.js';
import type { EventRouting } from '../event-stream/contracts.js';
import type { SplitBotResultOwners } from './split-results.js';
import { createSplitPlacedWork } from './split-work-native.js';
import type { createBotWorkSessions } from './work-sessions.js';

type OwnerOptions = Parameters<typeof createSplitBotOwner>[0];
type Results = Pick<ReturnType<typeof createDispatchResultsRuntime>, 'load' | 'register' | 'processPayload' | 'reconcile' | 'stop'>;
export type SplitBotHostPorts = Pick<OwnerOptions, 'upstream' | 'isSpaceSession'> & {
  readonly results: (owners: SplitBotResultOwners) => Results;
};
export type BotSubscriptionContext = Required<Pick<EventRouting, 'origin' | 'spaceId'>>;

export function createSplitBotHost(options: Omit<OwnerOptions, 'results'> & SplitBotHostPorts & {
  readonly work: OwnerOptions['work'] & SplitBotResultOwners['work'] & Pick<
    ReturnType<typeof createBotWorkSessions>,
    'prepareSplitAuxiliaryCreation' | 'admitDirectNative' | 'pullDelegation' | 'recoverDelegations'>;
}) {
  const owner = createSplitBotOwner({ ...options, results: { register: (entry) => results.register(entry) } });
  const results = options.results({ main: owner, work: options.work, readBot: options.readBot,
    listProjects: options.listProjects, isSpaceSession: options.isSpaceSession,
    admitWorkWake: (sessionId) => options.work.admitDirectNative({ sessionId }, owner.admitMainSession) });
  const delegation = {
    admit: (sessionId: string) => options.work.admitDirectNative({ sessionId }, owner.admitMainSession),
    create: async (request: Parameters<typeof options.work.prepareSplitAuxiliaryCreation>[0]) => {
      const admitted = await options.work.prepareSplitAuxiliaryCreation(request, owner.admitMainSession);
      return createSplitPlacedWork({ upstream: options.upstream, results, admitted },
        { ...request, parameters: admitted.parameters, projectId: admitted.projectId,
          projectDirectory: admitted.projectDirectory }, {});
    },
  };
  let stopping: Promise<void> | null = null;
  return {
    ...owner,
    pullWorkDelegation: (spaceId: string, sessionId: string) => options.work.pullDelegation(spaceId, sessionId, delegation),
    recoverWorkDelegations: (spaceId: string) => options.work.recoverDelegations(spaceId, delegation),
    async recover() {
      await results.load();
      await owner.recover();
      results.reconcile();
    },
    wake(sessionId: string, context: BotSubscriptionContext) {
      if (context.origin !== 'agent' || context.spaceId !== null || options.isSpaceSession(sessionId)) return;
      return owner.wake(sessionId);
    },
    processPayload(payload: Parameters<Results['processPayload']>[0], context: BotSubscriptionContext) {
      if (context.origin === 'space' && context.spaceId) return results.processPayload(payload, context.spaceId);
      if (context.origin === 'agent' && context.spaceId === null && options.upstream.origin) {
        return results.processPayload(payload, `agent:${options.upstream.origin}`);
      }
    },
    reconcile: results.reconcile,
    stop() {
      if (stopping) return stopping;
      stopping = Promise.allSettled([results.stop(), owner.stop()]).then((settled) => {
        const failures = settled.flatMap((result) => result.status === 'rejected' ? [result.reason] : []);
        if (failures.length) throw new AggregateError(failures, 'Split Bot host could not drain');
      });
      return stopping;
    },
  };
}
