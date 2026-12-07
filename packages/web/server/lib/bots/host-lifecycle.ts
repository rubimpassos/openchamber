import { BotServiceError } from './services.js';
import { failureCode } from './host-failures.js';
import type { HostIsolated, HostSessions, ReportHostAttention } from './host-contracts.js';
import type { createBotsRuntime } from './runtime.js';
import type { createBotProviderRuntime } from './provider-runtime.js';
import type { createBotDiscovery } from './discovery.js';
import type { createBotHostTools } from './host-tools.js';
import type { createHostArtifacts } from './host-artifacts.js';
import type { createSplitBotHost, BotSubscriptionContext } from './host-split.js';
import type { createBotWorkGoalQueues } from './work-queue-goals.js';
import type { createBotWorkSessions } from './work-sessions.js';
import type { createNativeArtifactHost } from './native-artifacts-host.js';

type LifecycleOptions = {
  readonly runtime: ReturnType<typeof createBotsRuntime>;
  readonly isolated: HostIsolated; readonly sessions: HostSessions;
  readonly providers: ReturnType<typeof createBotProviderRuntime>;
  readonly discovery: ReturnType<typeof createBotDiscovery>;
  readonly hostTools: ReturnType<typeof createBotHostTools> | null;
  readonly artifacts: ReturnType<typeof createHostArtifacts>;
  readonly listProjects: () => Promise<readonly { readonly id: string }[]>;
  readonly refreshIndex: (projectId: string) => Promise<void>;
  readonly reportAttention: ReportHostAttention;
  readonly release: () => void;
  readonly logger: Pick<Console, 'warn'>;
  readonly splitMain?: ReturnType<typeof createSplitBotHost> | null;
  readonly workQueues?: ReturnType<typeof createBotWorkGoalQueues> | null;
  readonly workSessions: Pick<ReturnType<typeof createBotWorkSessions>, 'list'>;
  readonly nativeArtifacts?: ReturnType<typeof createNativeArtifactHost> | null;
};
type StartResult = { readonly failures: readonly { readonly projectId: string; readonly code: string }[] };

export function createHostLifecycle({ runtime, isolated, sessions, providers, discovery, hostTools, artifacts,
  listProjects, refreshIndex, reportAttention, release, logger, splitMain, workQueues, workSessions, nativeArtifacts }: LifecycleOptions) {
  let started = false;
  let stopping = false;
  let startup: Promise<StartResult> | null = null;
  const work = new Set<Promise<unknown>>();
  const observe = <Value>(promise: PromiseLike<Value> | Value) => {
    const operation = Promise.resolve(promise).catch((error) => logger.warn('[bots]', failureCode.parse(error)));
    work.add(operation); void operation.finally(() => work.delete(operation)); return operation;
  };
  const recoverWorkGoals = async (spaceId?: string) => {
    if (!started || stopping || !workQueues) return;
    for (const session of await workSessions.list()) {
      if (stopping) return;
      if (!session.space || session.agent || spaceId !== undefined && session.space.spaceId !== spaceId) continue;
      try { await workQueues.recover(session.sessionId); }
      catch (error) {
        if (!stopping) logger.warn('[bots] native goal recovery unavailable', {
          sessionId: session.sessionId, projectId: session.projectId, spaceId: session.space.spaceId, code: failureCode.parse(error),
        });
      }
    }
  };
  return {
    get started() { return started; },
    get stopping() { return stopping; },
    observe,
    wakeMain(sessionId: string, context: BotSubscriptionContext) {
      if (started && !stopping) return observe(splitMain?.wake(sessionId, context));
    },
    reconnectMain(context: BotSubscriptionContext) {
      if (started && !stopping && splitMain && context.origin === 'agent' && context.spaceId === null) return observe((async () => {
        await splitMain.recover();
        await recoverWorkGoals();
      })());
    },
    processSplitPayload(...args: Parameters<ReturnType<typeof createSplitBotHost>['processPayload']>) {
      if (started && !stopping) return observe(splitMain?.processPayload(...args));
    },
    reconnectSpace(spaceId?: string) {
      if (started && !stopping) {
        if (spaceId) splitMain?.reconcile();
        return observe(recoverWorkGoals(spaceId));
      }
    },
    assertStarted() {
      if (!started || stopping) throw new BotServiceError('BOT_HOST_NOT_READY', 'The bot host is waiting for OpenCode readiness.', 'needs-you', 503);
    },
    start(): Promise<StartResult> {
      if (startup) return startup;
      if (stopping) return Promise.resolve({ failures: [] });
      startup = (async () => {
        const failures: { projectId: string; code: string }[] = [];
        for (const binding of await isolated.bindings()) {
          if (binding.state === 'removed') continue;
          for (const session of Object.values(binding.sessions)) sessions.track({ projectId: binding.projectId, botId: binding.botId,
            itemId: binding.itemId, sessionId: session.id, directory: binding.hostDirectory, stage: session.stage, isolated: true });
        }
        for (const project of await listProjects()) {
          try { await refreshIndex(project.id); }
          catch (error) { failures.push({ projectId: project.id, code: failureCode.parse(error) }); }
        }
        if (stopping) return { failures };
        started = true;
        if (splitMain) await splitMain.recover();
        if (stopping) return { failures };
        const recovered = await runtime.start();
        if (stopping) return { failures: [...failures, ...recovered.failures] };
        await sessions.restore(async (entry, error) => { await reportAttention({ ...entry, reason: failureCode.parse(error) }); });
        if (stopping) return { failures: [...failures, ...recovered.failures] };
        observe(artifacts.recover());
        if (nativeArtifacts) observe(nativeArtifacts.recover());
        for (const entry of sessions.entries()) if (entry.isolated && entry.stage === 'fixing') observe((async () => {
          const binding = await isolated.bindingFor({ sessionId: entry.sessionId });
          await isolated.forwardTools({ spaceId: binding.spaceId, sessionId: entry.sessionId })
            .catch((error) => reportAttention({ ...entry, reason: failureCode.parse(error) }));
        })());
        for (const entry of sessions.entries()) if (!entry.isolated && entry.stage === 'fixing' && hostTools) {
          observe(hostTools.forward(entry).catch((error) => reportAttention({ ...entry, reason: failureCode.parse(error) })));
        }
        if (!stopping) await providers.start();
        if (!stopping) await discovery.start();
        if (!stopping && workQueues) {
          await workQueues.start();
          await observe(recoverWorkGoals());
        }
        return { failures: [...failures, ...recovered.failures] };
      })();
      return startup;
    },
    async stop() {
      stopping = true;
      const failures: unknown[] = [];
      const cancellation = Promise.allSettled([runtime.stop(), splitMain?.stop(), workQueues?.stop()]).then((settled) => {
        for (const result of settled) if (result.status === 'rejected') failures.push(result.reason);
      });
      try { await startup; } catch (error) { failures.push(error); }
      await cancellation;
      const drain = async () => { while (work.size) await Promise.all([...work]); };
      for (const stop of [providers.stop, discovery.stop, drain, ...(nativeArtifacts ? [nativeArtifacts.flush] : []), sessions.stop, artifacts.flush]) {
        try { await stop(); } catch (error) { failures.push(error); }
      }
      release(); started = false;
      if (failures.length) throw new AggregateError(failures, 'Bot host shutdown could not fully drain');
    },
  };
}
