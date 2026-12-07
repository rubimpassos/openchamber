import { z } from 'zod';
import { createSessionGoal, GoalPreparationRefusedError } from '../session-goal/create.js';
import { botInputDigest } from './effect-owner.js';
import { createBotWorkGoalOwner, workGoalClient as clientFor, workGoalJson as json,
  workGoalObjectiveSchema as objectiveSchema, refuseWorkGoal as refuse } from './work-goal-owner.js';
import { botWorkGoalCommandSchema } from './work-goal-lifecycle-state.js';
import type { BotWorkGoalCommand, BotWorkGoalLifecycleEntry } from './work-goal-lifecycle-state.js';
import { bindBotWorkGoalRuntime } from './work-goal-runtime-binding.js';
import type { BotWorkGoal } from './work-goal-authority.js';
import { BotServiceError } from './services/contracts.js';
import { BotSpaceHttpError } from './isolated-transport.js';
import { dispatchBotWorkQueuedGoal, isBotWorkQueuedGoalDelivered } from './work-goal-queued-dispatch.js';
import { controlBotWorkGoal, projectBotWorkGoal, projectBotWorkGoalMetadata, projectBotWorkGoalChildMetadata, patchBotWorkGoalMetadata } from './work-goal-controls.js';
import type { BotWorkGoalScope } from './work-goal-owner.js';
type Preparing = Extract<BotWorkGoalLifecycleEntry, { phase: 'preparing' }>;
type Applied = Extract<BotWorkGoalLifecycleEntry, { phase: 'applied' }>;
type Options = Parameters<typeof createBotWorkGoalOwner>[0];
type CommandContext = { readonly sessionId: string; readonly scope?: BotWorkGoalScope };

export function createBotWorkGoalLifecycle({ dataDir, work, onChanged }: Options) {
  const owner = createBotWorkGoalOwner({ dataDir, work, onChanged });
  const { records, own, latest, save, authority, assertCurrent, inference } = owner;
  const ownCommand = <Result>(context: CommandContext, operation: Parameters<typeof owner.within<Result>>[1]) =>
    context.scope ? owner.within(context.scope, operation) : own(context.sessionId, operation);
  const begin = (context: CommandContext, command: BotWorkGoalCommand) => ownCommand(context, async (scope, record) => {
    const { sessionId } = context;
    const requestDigest = botInputDigest(command);
    const previous = record?.changes.find((entry) => entry.changeId === command.changeId);
    if (previous) {
      if (previous.requestDigest !== requestDigest) refuse('BOT_WORK_GOAL_CHANGE_REUSED');
      if (latest(record)?.changeId !== previous.changeId && previous.phase !== 'applied') refuse();
      return previous;
    }
    const current = latest(record);
    if (command.expected) await assertCurrent(record, command.expected);
    else if (record || await authority.current(scope.target)) refuse();
    const source = current?.phase === 'applied' ? owner.currentGoal(record) : current?.baseGoal ?? null;
    const at = Date.now();
    let entry: BotWorkGoalLifecycleEntry;
    switch (command.action) {
      case 'create':
      case 'replace': {
        if ((command.action === 'create') !== (command.expected === null)) refuse();
        const queuedChanges = command.queueOperationId
          ? record?.changes.filter((change) => change.queueOperationId === command.queueOperationId) ?? [] : [];
        const queued = queuedChanges.at(-1);
        if (queued && botInputDigest(queued.preparation) !== botInputDigest(command.preparation)) refuse('BOT_WORK_GOAL_CHANGE_REUSED');
        if (queued && !queued.fitted) {
          for (const entry of await authority.readAttempts(scope.target)) {
            if (entry.attempt.kind !== 'fitting' || !queuedChanges.some((change) =>
              change.phase !== 'registering' && botInputDigest(change.registration) === botInputDigest(entry.attempt.goal))) continue;
            switch (entry.state) {
              case 'pending': return refuse('BOT_WORK_GOAL_ATTEMPT_UNRESOLVED');
              case 'settled':
                switch (entry.outcome.kind) {
                  case 'uncertain': return refuse('BOT_WORK_GOAL_ATTEMPT_UNRESOLVED');
                  case 'known-unsent':
                  case 'submitted': break;
                  default: return entry.outcome satisfies never;
                }
                break;
              default: return entry satisfies never;
            }
          }
        }
        if (!record) {
          const session = await clientFor(scope).session.get({ sessionID: sessionId });
          const existing = z.object({ openchamber: z.object({ goal: z.unknown().optional() }).optional() }).parse(session.metadata ?? {});
          if (existing.openchamber?.goal != null) refuse('BOT_WORK_GOAL_EXISTING_METADATA');
        }
        const id = botInputDigest({ sessionId, changeId: command.changeId });
        entry = { phase: 'registering', action: command.action, changeId: command.changeId, requestDigest, expected: command.expected,
          goalId: `goal_${id}`, at, preparation: command.preparation, baseGoal: null, objectiveKey: `botgoal_${id}`,
          fitted: queued?.fitted ?? null, generated: null };
        if (command.queueOperationId) entry = { ...entry, queueOperationId: command.queueOperationId };
        break;
      }
      case 'pause':
      case 'resume': {
        if (!current || !command.expected) refuse();
        entry = { phase: 'registering', action: command.action, changeId: command.changeId, requestDigest, expected: command.expected,
          goalId: current.goalId, at, preparation: current.preparation, baseGoal: source?.id === current.goalId ? source : null,
          objectiveKey: source ? current.objectiveKey : `botgoal_${botInputDigest({ sessionId, changeId: command.changeId })}`,
          fitted: current.fitted, generated: null };
        if (current.queueOperationId) entry = { ...entry, queueOperationId: current.queueOperationId };
        break;
      }
      default: return command satisfies never;
    }
    await records.write({ sessionId }, { version: 1, target: scope.target, changes: [...(record?.changes ?? []), entry] });
    return entry;
  });
  const register = (context: CommandContext, entry: Extract<BotWorkGoalLifecycleEntry, { phase: 'registering' }>) =>
    ownCommand(context, async (scope, record): Promise<Preparing | Applied> => {
      const current = latest(record);
      if (!record || current?.changeId !== entry.changeId) refuse();
      switch (current.phase) {
        case 'preparing':
        case 'applied': return current;
        case 'registering': break;
        default: return current satisfies never;
      }
      const registration = await authority.register(scope.target, {
        changeId: entry.changeId, goalId: entry.goalId, inputDigest: botInputDigest(entry.preparation),
        previousGeneration: entry.expected?.generation ?? null,
      });
      const pending: Preparing = { ...entry, phase: 'preparing', registration };
      await save(record, pending);
      return pending;
    });
  const commit = (context: CommandContext, entry: Preparing, goal: Applied['goal']) =>
    ownCommand(context, async (_scope, record): Promise<Applied> => {
      const current = await assertCurrent(record, entry.registration);
      const previous = latest(current);
      if (previous?.phase === 'applied') return previous;
      const applied: Applied = { ...entry, phase: 'applied', goal };
      await save(current, applied);
      return applied;
    });
  const finish = async (context: CommandContext, entry: BotWorkGoalLifecycleEntry): Promise<Applied> => {
    const { sessionId } = context;
    let pending: Preparing;
    switch (entry.phase) {
      case 'applied': return entry;
      case 'registering': {
        const registered = await register(context, entry);
        switch (registered.phase) {
          case 'applied': return registered;
          case 'preparing': pending = registered; break;
          default: return registered satisfies never;
        }
        break;
      }
      case 'preparing': pending = entry; break;
      default: return entry satisfies never;
    }
    switch (pending.action) {
      case 'pause': return commit(context, pending, pending.baseGoal
        ? { ...pending.baseGoal, status: 'paused', statusReason: '', blockedStreak: 0, updatedAt: pending.at } : null);
      case 'resume':
        if (pending.baseGoal) return commit(context, pending, {
          ...pending.baseGoal, status: 'active', statusReason: 'resumed', turnsUsed: 0, blockedStreak: 0, updatedAt: pending.at,
        });
        break;
      case 'create':
      case 'replace': break;
      default: pending.action satisfies never;
    }
    if (pending.generated) await authority.settle((await own(sessionId, async (scope) => scope.target)), {
      attempt: pending.generated.attempt, outcome: { kind: 'submitted', receipt: { id: pending.generated.attempt.attemptId } },
    });
    const generator = await inference(sessionId, {
      registration: pending.registration, requestId: botInputDigest({ changeId: pending.changeId, kind: 'fitting' }), kind: 'fitting',
    }, (result) => own(sessionId, async (_scope, record) => {
      const current = await assertCurrent(record, pending.registration);
      if (latest(current)?.phase !== 'preparing') refuse();
      const text = result.text.trim().slice(0, 5_000);
      pending = { ...pending, generated: { ...result, text }, fitted: text || null };
      await save(current, pending);
    }));
    const target = await own(sessionId, async (scope) => scope.target);
    const generated = pending.generated;
    let applied: Applied | null = null;
    await createSessionGoal({
      sessionID: sessionId, directory: target.capture.directory,
      objective: pending.fitted ?? pending.preparation.objective, tokenBudget: pending.preparation.tokenBudget,
      providerID: target.capture.providerID, modelID: pending.preparation.modelID,
    }, {
      identity: { id: pending.goalId, createdAt: pending.at },
      generateSmallModelText: generated ? async () => ({
        text: generated.text, providerID: generated.attempt.providerID,
        modelID: generated.attempt.modelID, source: generated.source,
      }) : generator.generateSmallModelText,
      writeObjective: async (_sessionId, content) => {
        const fitted = objectiveSchema.parse({ content }).content;
        const scope = await own(sessionId, async (scope, record) => {
          const current = await assertCurrent(record, pending.registration);
          if (latest(current)?.phase !== 'preparing') refuse();
          pending = { ...pending, fitted };
          await save(current, pending);
          return scope;
        }).catch((cause: unknown) => { throw new GoalPreparationRefusedError({ cause }); });
        try {
          await json(scope, `/api/goals/objective/${pending.objectiveKey}`, z.object({ ok: z.literal(true) }), {
            method: 'PUT', body: JSON.stringify({ content: fitted }),
          });
        } catch (cause) {
          if (cause instanceof BotServiceError && (!(cause instanceof BotSpaceHttpError)
            || cause.response.status === 401 || cause.response.status === 403)) {
            throw new GoalPreparationRefusedError({ cause });
          }
          throw cause;
        }
        return { content: fitted };
      },
      persistSessionGoal: async (_sessionId, _directory, goal) => { applied = await commit(context, pending, goal); },
    });
    if (!applied) refuse();
    return applied;
  };
  return {
    apply: (sessionId: string, command: BotWorkGoalCommand) => {
      const context = { sessionId };
      return begin(context, botWorkGoalCommandSchema.parse(command)).then((entry) => finish(context, entry));
    },
    recover: (sessionId: string) => own(sessionId, async (_scope, record) => latest(record)).then((entry) => entry ? finish({ sessionId }, entry) : null),
    read: (sessionId: string) => own(sessionId, async (scope, record) => ({
      target: scope.target, change: latest(record), goal: owner.currentGoal(record),
    })),
    readSessionMetadata: owner.readSessionMetadata,
    inference,
    readObjective: owner.readObjective,
    bindRuntime: (sessionId: string, expected: BotWorkGoal) => bindBotWorkGoalRuntime(owner, { sessionId, expected }),
    dispatchQueued: (input: Parameters<typeof dispatchBotWorkQueuedGoal>[1]) => dispatchBotWorkQueuedGoal(owner, input),
    isQueuedGoalDelivered: (sessionId: string) => isBotWorkQueuedGoalDelivered(owner, sessionId),
    ownedTarget: (sessionId: string) => records.read({ sessionId }).then((record) => record?.target ?? null),
    projectChildMetadata: (input: Parameters<typeof projectBotWorkGoalChildMetadata>[1]) => projectBotWorkGoalChildMetadata(owner, input),
    project: (target: BotWorkGoalScope['target'], publish?: Parameters<typeof projectBotWorkGoal>[2]) => projectBotWorkGoal(owner, target, publish),
    projectMetadata: (target: BotWorkGoalScope['target'], metadata: unknown) => projectBotWorkGoalMetadata(owner, target, metadata),
    patchMetadata: (input: Parameters<typeof patchBotWorkGoalMetadata>[1]) => patchBotWorkGoalMetadata(owner, input),
    control: (input: Parameters<typeof controlBotWorkGoal>[1]) => controlBotWorkGoal(owner, input, (scope, command) => {
      const context = { sessionId: input.target.sessionId, scope };
      return begin(context, command).then((entry) => finish(context, entry));
    }),
  };
}
