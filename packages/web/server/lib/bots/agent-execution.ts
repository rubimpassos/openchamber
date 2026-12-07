import { botMigrationPathSchema, transferSourceSchema } from '../spaces/transfer-bundle.js';
import { botBoundaryError } from '../agent-server/bot-service-contract.js';
import type { BotServiceOperation, BotServiceReply } from '../agent-server/bot-service-contract.js';
import { checkedBotServiceReply, parseBotServiceInput } from '../agent-server/bot-service-codec.js';
import { createBotExecutionOwner, fail } from './agent-execution-owner.js';
import { createBotExecutionHandlers } from './agent-execution-handlers.js';
import type { CallOptions, ExecutionDependencies, ExecutionScope } from './agent-execution.types.js';
import { assertBotLeadAction } from '../session-lead/bot-guidance.js';
import { createBotMainCreateInbox } from './main-create-inbox.js';
import { createBotMainExecutionAccess } from './agent-execution-main.js';
import type { BotMainCreateResult } from '../agent-server/bot-service-main-inbox-contract.js';
import type { ControlInput } from '../openchamber-control/contracts.js';
import type { ControlOptions } from '../openchamber-control/service.js';

export function createBotExecutionServices(deps: ExecutionDependencies) {
  const owner = createBotExecutionOwner(deps);
  const { gateway, inbox, registeredProject, registeredScope, watchScope, trustRetainedCheckout, worktreesFor } = owner;
  const main = createBotMainExecutionAccess(owner);
  const mainInbox = createBotMainCreateInbox(owner, { onPending: async ({ sessionId, requestId }) => {
    if (!deps.updateMetadata) throw botBoundaryError('BOT_EXECUTION_METADATA_UNAVAILABLE', 503);
    await deps.updateMetadata(sessionId, { openchamber: { botMainCreatePending: requestId } });
  } });
  const handlers = createBotExecutionHandlers(owner, mainInbox);
  let stopping = false;
  let shutdown: Promise<void> | null = null;
  const activeProofs = new Map<AbortController, Promise<unknown>>();
  const activeMainCreates = new Map<AbortController, {
    readonly running: Promise<BotMainCreateResult>; readonly signal: AbortSignal;
  }>();
  const cleanupTimeoutMs = deps.proofCleanupTimeoutMs ?? 30_000;
  if (!Number.isSafeInteger(cleanupTimeoutMs) || cleanupTimeoutMs < 1 || cleanupTimeoutMs > 60_000) throw new TypeError('Proof cleanup needs a bounded deadline');
  const perform = async <Operation extends BotServiceOperation, Input>(operation: Operation, raw: Input, { signal }: CallOptions = {}): Promise<BotServiceReply<Operation>> => {
    const captured = parseBotServiceInput(operation, raw);
    const allowMissingCheckout = operation === 'worktree-remove' || operation === 'worktree-read-publication'
      || operation === 'worktree-reconcile' && 'operation' in captured && captured.operation === 'remove';
    if ('scope' in captured) await registeredScope(captured.scope, allowMissingCheckout);
    else if ('project' in captured) await registeredProject(captured.project);
    if ('authority' in captured) {
      await registeredProject(captured.authority.project);
      watchScope(captured.authority, 'trustedMigrationPath' in captured ? captured.trustedMigrationPath : undefined,
        'expectedDirectory' in captured ? captured.expectedDirectory : undefined);
    }
    return checkedBotServiceReply(operation, captured, await handlers[operation](captured, { signal }));
  };
  const execute = <Operation extends BotServiceOperation, Input>(operation: Operation, raw: Input, { signal }: CallOptions = {}): Promise<BotServiceReply<Operation>> => {
    if (stopping) return Promise.reject(botBoundaryError('BOT_EXECUTION_STOPPED', 503));
    if (operation !== 'proof') return perform(operation, raw, { signal });
    const controller = new AbortController();
    const cancellation = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const running = perform(operation, raw, { signal: cancellation });
    activeProofs.set(controller, running);
    void running.then(() => activeProofs.delete(controller), () => activeProofs.delete(controller));
    return running;
  };
  const handleMainCreate = async <Value>(input: ControlInput | undefined,
    context: Pick<ControlOptions, 'callerSessionId' | 'contextSessionId' | 'contextCallId' | 'signal'>,
    ordinary: () => Promise<Value>) => {
    if (stopping) throw botBoundaryError('BOT_EXECUTION_STOPPED', 503);
    context.signal?.throwIfAborted();
    const sessionId = context.callerSessionId;
    if (!sessionId) throw botBoundaryError('BOT_MAIN_CALLER_REQUIRED', 400);
    const claimed = await main.lookup(sessionId);
    if (stopping) throw botBoundaryError('BOT_EXECUTION_STOPPED', 503);
    context.signal?.throwIfAborted();
    if (claimed === null) return ordinary();
    if (context.contextSessionId !== sessionId || !context.contextCallId) throw botBoundaryError('BOT_MAIN_CALLER_REQUIRED', 400);
    const controller = new AbortController();
    const signal = context.signal ? AbortSignal.any([context.signal, controller.signal]) : controller.signal;
    const running = mainInbox.request({ sessionId, callId: context.contextCallId }, input, { signal }).catch((failure) => {
      if (signal.aborted) throw signal.reason;
      throw failure;
    });
    activeMainCreates.set(controller, { running, signal });
    void running.then(() => activeMainCreates.delete(controller), () => activeMainCreates.delete(controller));
    return running;
  };
  const resolveMainDirectory = async (sessionId: string) => {
    const record = await main.lookup(sessionId);
    return record === null ? null : main.locate(record).session.directory;
  };
  const resolveTransferSource = async <Input>(value: Input, { trustedMigrationPath }: { readonly trustedMigrationPath?: ExecutionScope['trustedMigrationPath'] } = {}) => {
    if (stopping) throw botBoundaryError('BOT_EXECUTION_STOPPED', 503);
    const source = transferSourceSchema.parse(value);
    if (source.kind !== 'bot-checkout') fail('BOT_EXECUTION_CHECKOUT_MISMATCH');
    const project = await registeredProject({ id: source.projectId, path: source.projectDirectory });
    const captured = trustedMigrationPath === undefined ? undefined : botMigrationPathSchema.parse(trustedMigrationPath);
    if (captured && (captured.projectId !== source.projectId || captured.itemId !== source.itemId)) fail('BOT_MIGRATION_PATH_AUTHORITY_MISMATCH');
    const scope = await trustRetainedCheckout({ project, bot: { id: source.botId }, item: { id: source.itemId, botId: source.botId },
      checkoutKey: source.checkoutKey, trustedMigrationPath: captured });
    return worktreesFor(scope).resolveTransferSource(source, { trustedMigrationPath: captured });
  };
  const stop = () => {
    if (shutdown) return shutdown;
    stopping = true;
    for (const controller of activeProofs.keys()) controller.abort();
    for (const controller of activeMainCreates.keys()) controller.abort();
    const mainCalls = [...activeMainCreates.values()].map(({ running, signal }) => running.catch((failure) => {
      if (!signal.aborted || failure !== signal.reason) throw failure;
    }));
    const pending = [...activeProofs.values(), ...mainCalls, Promise.resolve().then(() => gateway.stop())];
    const cleanup = (async () => {
      const deadline = AbortSignal.timeout(cleanupTimeoutMs);
      const { promise: expired, reject } = Promise.withResolvers<never>();
      const expire = () => reject(botBoundaryError('BOT_PROOF_CLEANUP_TIMEOUT', 503));
      deadline.addEventListener('abort', expire, { once: true });
      try {
        const settled = await Promise.race([Promise.allSettled(pending), expired]);
        const failures = settled.filter((result) => result.status === 'rejected').map((result) => result.reason);
        if (failures.length) throw new AggregateError(failures, 'Bot execution cleanup failed');
      } finally { deadline.removeEventListener('abort', expire); }
    })();
    shutdown = Promise.allSettled([cleanup, owner.artifacts.capture.flush()]).then((settled) => {
      const failures: unknown[] = settled.filter((result) => result.status === 'rejected').map((result) => result.reason);
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, 'Bot execution shutdown could not fully drain');
    });
    return shutdown;
  };
  return Object.freeze({ agentServer: true as const, execute, handleMainCreate, resolveMainDirectory,
    readMainPurpose: main.readPurpose, worktrees: Object.freeze({ resolveTransferSource }),
    isBotSession: async (sessionId: string) => Boolean(await owner.resolveArtifactBinding(sessionId)),
    artifacts: owner.artifacts,
    assertConversationControlTarget: async (action: string, sessionId: string | undefined) => {
      if (sessionId && (await owner.resolveArtifactBinding(sessionId))?.producer.role === 'conversation') assertBotLeadAction(action);
    },
    handleTool: <Input>(request: Input, options?: Parameters<typeof inbox.request>[1]) => stopping ? Promise.reject(botBoundaryError('BOT_EXECUTION_STOPPED', 503)) : inbox.request(request, options), stop });
}
