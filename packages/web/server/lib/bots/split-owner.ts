import { createOwnerBotMainSessions } from './owner-main-sessions.js';
import { createOwnerBotMainCreate } from './owner-main-create.js';
import { createSplitBotWorkCreate } from './split-work-create.js';
import { createAgentBotMainResultReceiver, createAgentBotMainSessions } from '../agent-server/bot-service-main.js';
import { BotServiceError } from './services/contracts.js';
import type { BotMainResultReceiver } from '../agent-server/bot-service-main.js';
import type { BotUpstream } from '../agent-server/bot-services.types.js';
import type { createBotWorkSessions } from './work-sessions.js';
import { createAgentBotNativeCheckouts } from '../agent-server/bot-service-native-checkout.js';
import type { AgentUpstream } from '../agent-server/agent-upstream.js';
import { isAgentPayloadAllowed } from '../agent-server/session-boundary.js';
import { createSplitAgentResultSource } from './split-agent-result-source.js';
import { createAgentBotNativeWorkAdmission } from '../agent-server/bot-service-native-work-admission.js';
import type { BotNativeWorkFollowUpAdmission } from '../agent-server/bot-service-native-work-admission.js';
import type { SplitWorkQueueMainAdmission } from './split-work-dispatch.js';
import { createSplitMainAdmission } from './split-main-admission.js';
import type { MainArchiveInput } from './split-main-admission.js';

type Options = Omit<Parameters<typeof createOwnerBotMainSessions>[0], 'upstream'> & {
  readonly upstream: BotUpstream & Partial<Pick<AgentUpstream, 'origin' | 'fetch'>>;
  readonly work: Pick<ReturnType<typeof createBotWorkSessions>, 'prepareSplitMainCreation' | 'read' | 'assertSplitNativeCheckout'>;
  readonly results: Parameters<typeof createSplitBotWorkCreate>[0]['results'];
  readonly isSpaceSession: Parameters<typeof createSplitBotWorkCreate>[0]['isSpaceSession'];
};

export function createSplitBotOwner(options: Options) {
  const lifetime = new AbortController();
  const stopped = new DOMException('The split Bot owner has stopped.', 'AbortError');
  const upstream: BotUpstream = {
    request: (input) => options.upstream.request({ ...input, signal: input.signal
      ? AbortSignal.any([input.signal, lifetime.signal]) : lifetime.signal }),
  };
  const mains = createOwnerBotMainSessions({ ...options, upstream });
  const consumer = createOwnerBotMainCreate({ ...options, mains,
    create: createSplitBotWorkCreate({ upstream, work: options.work, results: options.results,
      isSpaceSession: options.isSpaceSession }) });
  const active = new Set<Promise<unknown>>();
  const pending = new Set<string>();
  const runners = new Map<string, Promise<void>>();
  const failures = new Map<string, unknown>();
  let stopPromise: Promise<void> | undefined;

  const admit = <Result>(operation: () => Promise<Result>): Promise<Result> => {
    if (lifetime.signal.aborted) return Promise.reject(stopped);
    const task = Promise.resolve().then(() => {
      lifetime.signal.throwIfAborted();
      return operation();
    }).catch((cause: unknown) => {
      if (lifetime.signal.aborted) throw stopped;
      throw cause;
    });
    active.add(task);
    void task.then(() => active.delete(task), () => active.delete(task));
    return task;
  };
  const enqueue = (botId: string) => {
    if (lifetime.signal.aborted) return;
    pending.add(botId);
    if (runners.has(botId)) return;
    const task = admit(async () => {
      while (!lifetime.signal.aborted && pending.delete(botId)) {
        await consumer.pull(botId, { signal: lifetime.signal }).then((result) => {
          failures.delete(botId);
          if (result.reschedule) pending.add(botId);
        }, (cause: unknown) => {
          if (!lifetime.signal.aborted) failures.set(botId, cause);
        });
        if (!lifetime.signal.aborted && pending.has(botId)) await new Promise<void>((resolve) => setImmediate(resolve));
      }
    });
    runners.set(botId, task);
    const finished = () => {
      runners.delete(botId);
      if (pending.has(botId)) enqueue(botId);
    };
    void task.then(finished, finished);
  };
  const settle = async () => {
    while (active.size) await Promise.allSettled([...active]);
  };
  const readCapture = async (botId: string) =>
    (await mains.readyCaptures()).find((entry) => entry.capture.botId === botId) ?? null;
  const checkouts = createAgentBotNativeCheckouts(upstream, { assertCurrent: async (request) => {
    const main = await readCapture(request.owner.botId);
    if (!main) throw new BotServiceError('BOT_MAIN_CAPTURE_MISMATCH', 'The work has no current private Bot main.');
    await options.work.assertSplitNativeCheckout(request, main);
  } });
  const resolveProject = async (projectId: string) => {
    const matches = (await options.listProjects()).filter((project) => project.id === projectId);
    return matches.length === 1 ? matches[0] ?? null : null;
  };
  const execution = createAgentBotMainSessions(upstream, { readCapture, resolveProject, readBot: options.readBot });
  const withMainCapture = <Result>(sessionId: string,
    operation: (capture: Parameters<typeof mains.withCurrent>[0]) => Promise<Result>) => admit(async () => {
    const capture = (await mains.readyCaptures()).find((entry) => entry.capture.session.sessionId === sessionId);
    return capture ? mains.withCurrent(capture, () => operation(capture)) : null;
  });
  const mainAdmission = createSplitMainAdmission({ mains, execution, resolveProject, readBot: options.readBot, upstream });
  const admitCapturedMain = mainAdmission.read;
  const withMainAdmission: SplitWorkQueueMainAdmission = async (sessionId, operation) => {
    const admitted = await withMainCapture(sessionId, async (capture) => {
      let held = true;
      const assertHeld = (requestedId: string) => {
        lifetime.signal.throwIfAborted();
        if (!held || requestedId !== capture.capture.session.sessionId) {
          throw new BotServiceError('BOT_MAIN_CAPTURE_MISMATCH', 'The main recheck needs its held owner scope.', 'refused', 403);
        }
      };
      const recheck = (requestedId: string) => admit(async () => {
        assertHeld(requestedId);
        const current = await admitCapturedMain(capture, false);
        assertHeld(requestedId);
        return current;
      });
      try {
        await recheck(sessionId);
        return { value: await operation(recheck) };
      } finally { held = false; }
    });
    if (!admitted) throw new BotServiceError('BOT_MAIN_CAPTURE_MISMATCH', 'The session is not a current private Bot main.');
    return admitted.value;
  };
  const withAgentWorkCurrent: BotNativeWorkFollowUpAdmission['withCurrent'] = (sessionId, operation) => admit(async () => {
    const binding = await options.work.read(sessionId);
    const capture = binding && await readCapture(binding.botId);
    if (!binding?.agent || !capture || capture.capture.session.sessionId !== binding.mainSessionId) {
      throw new BotServiceError('BOT_WORK_SOURCE_UNAVAILABLE', 'The agent work has no current acknowledged owner.', 'needs-you', 503);
    }
    return mains.withCurrent(capture, async () => {
      const work = await options.work.read(sessionId);
      const bot = await options.readBot(binding.botId);
      const project = work && await resolveProject(work.projectId);
      const setupProject = await resolveProject(capture.projectId);
      if (!work || !bot || !project || !setupProject) {
        throw new BotServiceError('BOT_PROJECT_ACCESS_REQUIRED', 'The agent result needs its current registered projects.', 'needs-you', 503);
      }
      return operation({ work, bot, project, setupProject, main: capture });
    });
  });
  const sourceReader = options.upstream.origin && options.upstream.fetch
    ? createSplitAgentResultSource({ origin: options.upstream.origin, fetch: options.upstream.fetch },
      { withCurrent: withAgentWorkCurrent, isSpaceSession: options.isSpaceSession })
    : undefined;
  const nativeWork = createAgentBotNativeWorkAdmission(upstream, {
    withCurrent: withAgentWorkCurrent, isSpaceSession: options.isSpaceSession,
  });
  const receiverFor = (sessionId: string): Promise<BotMainResultReceiver> => admit(async () => {
    const capture = (await mains.readyCaptures()).find((entry) => entry.capture.session.sessionId === sessionId);
    if (!capture) throw new BotServiceError('BOT_MAIN_CAPTURE_MISMATCH', 'The session is not a current private Bot main.');
    const receiver = createAgentBotMainResultReceiver(upstream, {
      capture, readCapture, resolveProject, readBot: options.readBot,
      hasSourceWork: async ({ main, sourceSessionId }) => {
        const binding = await options.work.read(sourceSessionId);
        if (!binding || binding.sessionId !== sourceSessionId || binding.role !== 'work'
          || binding.botId !== main.capture.botId || binding.mainSessionId !== sessionId
          || binding.parentSessionId !== sessionId) return false;
        const bot = await options.readBot(binding.botId);
        const project = await resolveProject(binding.projectId);
        if (binding.agent) {
          return Boolean(!binding.space && bot?.enabled && !bot.isolated && Object.hasOwn(bot.projects, binding.projectId)
            && project?.path === binding.agent.projectDirectory && !options.isSpaceSession(sessionId)
            && isAgentPayloadAllowed(binding, options.isSpaceSession));
        }
        return Boolean(bot?.enabled && bot.isolated && Object.hasOwn(bot.projects, binding.projectId)
          && binding.space?.rootSessionId === sourceSessionId && project?.path === binding.space.hostDirectory);
      },
    });
    return {
      isSessionArchived: (id) => admit(async () => receiver.isSessionArchived(id)),
      sendSynthetic: (id, message) => admit(() => receiver.sendSynthetic(id, message)),
    };
  });

  return {
    admitAgentWorkSession: (input: Parameters<typeof nativeWork.admit>[0]) =>
      admit(() => nativeWork.admit(input, { signal: lifetime.signal })),
    agentResultSource: sourceReader
      ? (sessionId: string) => admit(() => sourceReader(sessionId, { signal: lifetime.signal })) : undefined,
    nativeCheckouts: {
      create: (request: Parameters<typeof checkouts.create>[0]) => admit(() => checkouts.create(request)),
      resolve: (request: Parameters<typeof checkouts.resolve>[0]) => admit(() => checkouts.resolve(request)),
    },
    ensure: (botId: string) => admit(async () => {
      const main = await mains.ensure(botId);
      lifetime.signal.throwIfAborted();
      enqueue(botId);
      return main;
    }),
    read: (botId: string) => admit(() => mains.read(botId)),
    withMainAdmission,
    admitMainSession: (sessionId: string, { refreshPurpose = true }: { readonly refreshPurpose?: boolean } = {}) =>
      withMainCapture(sessionId, (capture) => admitCapturedMain(capture, refreshPurpose)),
    archiveMainSession: (sessionId: string, input: MainArchiveInput) =>
      withMainCapture(sessionId, (capture) => {
        if (options.isSpaceSession(sessionId)) throw new BotServiceError('BOT_MAIN_SCOPE_MISMATCH', 'The main belongs to a Space.', 'refused', 403);
        return mainAdmission.archive(capture, input);
      }),
    renameMainSession: (sessionId: string, input: { readonly directory: string; readonly title: string }) =>
      withMainCapture(sessionId, async (capture) => {
        const current = await admitCapturedMain(capture, false);
        if (input.directory !== current.directory) throw new BotServiceError('BOT_MAIN_SCOPE_MISMATCH', 'The title update needs the verified main directory.', 'refused', 403);
        if (!options.upstream.fetch || !options.upstream.origin) throw new BotServiceError('BOT_MAIN_CONTROL_UNAVAILABLE', 'The authenticated main update bridge is unavailable.', 'refused', 503);
        return options.upstream.fetch(`${options.upstream.origin}/api/session/${encodeURIComponent(current.sessionId)}`, {
          method: 'PATCH', signal: lifetime.signal, body: JSON.stringify({ title: input.title }),
          headers: { 'content-type': 'application/json', 'x-opencode-directory': encodeURIComponent(current.directory) },
        });
      }),
    mainFor: (sessionId: string) => admit(async () => {
      const botId = await mains.botFor(sessionId);
      if (!botId) return null;
      const main = await mains.read(botId);
      return main?.sessionId === sessionId ? { botId, directory: main.directory } : null;
    }),
    receiverFor,
    wake: (sessionId: string) => admit(async () => {
      const botId = await mains.botFor(sessionId);
      if (botId) enqueue(botId);
    }),
    recover: () => admit(async () => {
      for (const capture of await mains.readyCaptures()) enqueue(capture.capture.botId);
    }),
    drain: async () => {
      await settle();
      if (failures.size) throw new AggregateError([...failures.values()], 'Some split Bot mains remain unsettled.');
    },
    stop: () => {
      if (stopPromise) return stopPromise;
      lifetime.abort(stopped);
      pending.clear();
      stopPromise = settle();
      return stopPromise;
    },
  };
}
