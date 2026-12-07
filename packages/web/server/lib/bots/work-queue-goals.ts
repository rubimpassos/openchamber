import { randomUUID } from 'node:crypto';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { createBotWorkQueues } from './work-queue.js';
import type { BotWorkQueueOptions, BotWorkQueueCapture, BotWorkQueuedGoalPreparation } from './work-queue.js';
import { createBotWorkGoalLifecycle } from './work-goal-lifecycle.js';
import { createBotWorkGoalAuditHost } from './work-goal-audit-host.js';
import { refuseWorkGoal, sameWorkGoal } from './work-goal-owner.js';
import type { createBotWorkSessions } from './work-sessions.js';
import type { BotWorkGoalCommand } from './work-goal-lifecycle-state.js';
import type { BotWorkGoal } from './work-goal-authority.js';

type AuditHost = Awaited<ReturnType<typeof createBotWorkGoalAuditHost>>;
type Options = Pick<BotWorkQueueOptions, 'dataDir' | 'globalEventHub' | 'publishCapturedQueueUpdate'> & {
  readonly work: ReturnType<typeof createBotWorkSessions>;
  readonly timing?: Parameters<typeof createBotWorkGoalAuditHost>[0]['timing'];
  readonly onGoalChanged?: ((sessionId: string) => void) | undefined;
};
type Activation = { readonly ok: true } | { readonly ok: false; readonly cause: unknown };
type RetiredDrain = { readonly ok: true } | { readonly ok: false; readonly cause: unknown };

export function createBotWorkGoalQueues(options: Options) {
  const { work, dataDir, globalEventHub } = options;
  const lifecycle = createBotWorkGoalLifecycle({ dataDir, work, onChanged: options.onGoalChanged });
  const mounts = new Map<string, { readonly registration: BotWorkGoal; readonly host: AuditHost }>();
  const operations = new Map<string, Promise<unknown>>();
  const activations = new Map<string, Promise<Activation>>();
  const retired = new Set<Promise<RetiredDrain>>();
  let stopped = false;
  const lifetime = new AbortController();
  const assertOpen = () => { if (stopped) refuseWorkGoal('BOT_WORK_QUEUE_STOPPED'); };
  const own = <Result>(sessionId: string, operation: () => Promise<Result>) => {
    assertOpen();
    const run = () => { assertOpen(); return operation(); };
    const pending = (operations.get(sessionId) ?? Promise.resolve()).then(run, run);
    operations.set(sessionId, pending);
    void pending.then(() => {
      if (operations.get(sessionId) === pending) operations.delete(sessionId);
    }, () => {
      if (operations.get(sessionId) === pending) operations.delete(sessionId);
    });
    return pending;
  };
  const detach = (sessionId: string, expected: BotWorkGoal) => {
    const previous = mounts.get(sessionId);
    if (!previous || !sameWorkGoal(previous.registration, expected)) return;
    previous.host.stop();
    if (mounts.get(sessionId) === previous) mounts.delete(sessionId);
    const drain = previous.host.drain().then(
      (): RetiredDrain => ({ ok: true }),
      (cause: unknown): RetiredDrain => ({ ok: false, cause }),
    );
    retired.add(drain);
    void drain.then((result) => { if (result.ok) retired.delete(drain); });
  };
  const retire = async (sessionId: string, expected?: BotWorkGoal) => {
    const previous = mounts.get(sessionId);
    if (!previous || expected && !sameWorkGoal(previous.registration, expected)) return;
    previous.host.stop();
    await previous.host.drain();
    if (mounts.get(sessionId) === previous) mounts.delete(sessionId);
  };
  const drainRetired = async () => {
    const results = await Promise.all([...retired]);
    const failures = results.flatMap((result) => result.ok ? [] : [result.cause]);
    if (failures.length) throw new AggregateError(failures, 'Bot retired goal hosts could not drain');
  };
  const activate = async (sessionId: string) => {
    assertOpen();
    const current = await lifecycle.read(sessionId);
    const change = current.change;
    if (change?.phase !== 'applied' || current.goal?.status !== 'active'
      || !await lifecycle.isQueuedGoalDelivered(sessionId)) {
      await retire(sessionId);
      return;
    }
    let mount = mounts.get(sessionId);
    if (!mount || !sameWorkGoal(mount.registration, change.registration)) {
      await retire(sessionId);
      const hostOptions: Parameters<typeof createBotWorkGoalAuditHost>[0] = {
        goals: lifecycle, sessionId, registration: change.registration, events: globalEventHub,
      };
      const host = await createBotWorkGoalAuditHost(options.timing ? { ...hostOptions, timing: options.timing } : hostOptions);
      if (stopped) { host.stop(); await host.drain(); assertOpen(); }
      mount = { registration: change.registration, host };
      mounts.set(sessionId, mount);
    }
    await mount.host.recover();
    activations.delete(sessionId);
  };
  const reconcileRefusal = async (sessionId: string, cause: unknown): Promise<never> => {
    try { await activate(sessionId); }
    catch { await retire(sessionId); }
    throw cause;
  };
  const prepare = async (capture: BotWorkQueueCapture, input: BotWorkQueuedGoalPreparation) => {
    const current = await lifecycle.read(input.sessionID);
    if (!sameWorkGoal(current.target, { capture, sessionId: input.sessionID })
      || input.directory !== capture.directory || input.providerID !== capture.providerID || !input.modelID) {
      refuseWorkGoal('BOT_WORK_QUEUE_SCOPE_MISMATCH');
    }
    const previous = current.change;
    const preparation = { objective: input.objective.trim(), tokenBudget: input.tokenBudget, modelID: input.modelID };
    let command: BotWorkGoalCommand;
    if (previous?.queueOperationId === input.operationId) {
      if (!sameWorkGoal(previous.preparation, preparation)) refuseWorkGoal('BOT_WORK_GOAL_CHANGE_REUSED');
      switch (previous.action) {
        case 'create':
        case 'replace':
          command = { action: previous.action, changeId: previous.changeId, queueOperationId: input.operationId,
            expected: previous.expected, preparation };
          break;
        case 'pause': return refuseWorkGoal();
        case 'resume':
          if (previous.phase !== 'applied') await lifecycle.recover(input.sessionID);
          return;
        default: return previous.action satisfies never;
      }
    } else if (!previous) {
      command = { action: 'create', changeId: input.operationId, queueOperationId: input.operationId, expected: null, preparation };
    } else {
      if (previous.phase === 'registering') refuseWorkGoal();
      command = { action: 'replace', changeId: `${input.operationId}:after:${previous.registration.generation}`,
        queueOperationId: input.operationId, expected: previous.registration, preparation };
    }
    await lifecycle.apply(input.sessionID, command).catch((cause: unknown) => reconcileRefusal(input.sessionID, cause));
    await retire(input.sessionID);
  };
  const queues = createBotWorkQueues({
    dataDir, globalEventHub, publishCapturedQueueUpdate: options.publishCapturedQueueUpdate,
    readWorkSession: work.read, listWorkSessions: work.list,
    captureForSession: work.captureQueue, assertCurrentWorkDispatch: work.assertQueueDispatch,
    dispatchNative: (input) => lifecycle.dispatchQueued(input),
    readReadyCapturedSpace: async (capture) => ({
      ...await work.readQueueSpace(capture),
      prepareGoalInCapturedSpace: (input) => own(input.sessionID, () => prepare(capture, input)),
    }),
    onPromptSent: (sessionId) => {
      const activated = own(sessionId, () => activate(sessionId)).then(
        (): Activation => ({ ok: true }),
        (cause: unknown): Activation => ({ ok: false, cause }),
      );
      activations.set(sessionId, activated);
    },
  });
  const recover = (sessionId: string) => own(sessionId, async () => {
    await activate(sessionId);
  });
  return {
    queues,
    goals: {
      ...lifecycle,
      recover: (sessionId: string) => own(sessionId, async () => {
        await retire(sessionId);
        const applied = await lifecycle.recover(sessionId);
        await activate(sessionId);
        return applied;
      }),
      apply: (sessionId: string, command: BotWorkGoalCommand) => own(sessionId, () =>
        lifecycle.apply(sessionId, command).then(async (applied) => {
          await activate(sessionId);
          return applied;
        }).catch((cause: unknown) => reconcileRefusal(sessionId, cause))),
    },
    control: async (target: Parameters<typeof lifecycle.project>[0], action: 'pause' | 'resume' | 'stop', resume = false) => {
      assertOpen();
      const selected = await lifecycle.read(target.sessionId);
      if (!sameWorkGoal(selected.target, target) || selected.change?.phase !== 'applied' || !selected.goal) {
        refuseWorkGoal('BOT_WORK_GOAL_CONTROL_UNAVAILABLE');
      }
      const registration = selected.change.registration;
      return own(target.sessionId, async () => {
        const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(10_000)]);
        const changeId = randomUUID();
        const startedAt = performance.now();
        if (action === 'stop') console.log('[qa-goal-control-trace]', JSON.stringify({
          phase: 'serialized-start', sessionId: target.sessionId, changeId, startedAt,
          sessionLockKeyDigest: digestMutationInput({ sessionId: target.sessionId }),
          mainLockKeyDigest: digestMutationInput({ botId: target.capture.botId }),
        }));
        signal.throwIfAborted();
        detach(target.sessionId, registration);
        try {
          if (action === 'stop') console.log('[qa-goal-control-trace]', JSON.stringify({
            phase: 'lifecycle-control-start', sessionId: target.sessionId, changeId,
            elapsedMs: performance.now() - startedAt, signalAborted: signal.aborted,
            sessionLockKeyDigest: digestMutationInput({ sessionId: target.sessionId }),
            mainLockKeyDigest: digestMutationInput({ botId: target.capture.botId }),
          }));
          const result = await lifecycle.control({
            target, registration, action, resume, changeId, signal, isCurrent: () => !stopped && !signal.aborted,
          });
          if (action === 'stop') console.log('[qa-goal-control-trace]', JSON.stringify({
            phase: 'lifecycle-control-end', sessionId: target.sessionId, changeId,
            elapsedMs: performance.now() - startedAt, signalAborted: signal.aborted,
            sessionLockKeyDigest: digestMutationInput({ sessionId: target.sessionId }),
            mainLockKeyDigest: digestMutationInput({ botId: target.capture.botId }),
          }));
          if (action === 'resume' || resume) await activate(target.sessionId);
          return result;
        } catch (cause) {
          if (action === 'stop') console.log('[qa-goal-control-trace]', JSON.stringify({
            phase: 'lifecycle-control-error', sessionId: target.sessionId, changeId,
            elapsedMs: performance.now() - startedAt, signalAborted: signal.aborted,
            reason: signal.reason instanceof Error ? signal.reason.name : undefined,
            sessionLockKeyDigest: digestMutationInput({ sessionId: target.sessionId }),
            mainLockKeyDigest: digestMutationInput({ botId: target.capture.botId }),
          }));
          if (!stopped) {
            const current = await lifecycle.read(target.sessionId);
            if (current.change?.phase === 'applied' && sameWorkGoal(current.change.registration, registration)) await activate(target.sessionId);
          }
          throw cause;
        }
      });
    },
    start: queues.start,
    recover,
    async drain() {
      await Promise.all([...operations.values()]);
      const results = await Promise.all(activations.values());
      const failed = results.filter((result) => !result.ok);
      if (failed.length) throw new AggregateError(failed.map((result) => result.cause), 'Bot queued goal activation failed');
      await Promise.all([...mounts.values()].map(({ host }) => host.drain()));
      await drainRetired();
    },
    async stop() {
      stopped = true;
      lifetime.abort();
      for (const { host } of mounts.values()) host.stop();
      const results = await Promise.allSettled([queues.stop(), Promise.allSettled([...operations.values()])]);
      await Promise.all([...mounts.keys()].map((sessionId) => retire(sessionId)));
      await drainRetired();
      const failed = results.filter((result) => result.status === 'rejected');
      if (failed.length) throw new AggregateError(failed.map((result) => result.reason), 'Bot goal queues could not drain');
    },
  };
}
