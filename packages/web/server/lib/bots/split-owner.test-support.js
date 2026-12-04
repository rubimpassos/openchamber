import { fixture as placedFixture } from './split-work-create.test-support.js';
import { cleanups } from '../agent-server/bot-service-main.test-support.js';
import { createSplitBotOwner } from './split-owner.js';
import { createBotWorkSessions } from './work-sessions.js';
import { BotServiceError } from './services/contracts.js';
import { createDispatchResultsRuntime } from '../dispatch-results/runtime.js';

export async function fixture({ retryDelayMs, nativeCheckout = false, placementFactory, ownerFactory = createSplitBotOwner } = {}) {
  const f = await placedFixture({ nativeCheckout, placementFactory });
  const bots = [f.bot];
  const control = { beforeRequest: async () => {}, beforeWorkProjects: async () => {} };
  const calls = [];
  const upstream = { request: async (input) => {
    const operation = input.path.split('/').at(-1);
    const body = JSON.parse(input.body);
    calls.push({ operation, body, signal: input.signal });
    await control.beforeRequest(operation, body, input.signal);
    input.signal?.throwIfAborted();
    return f.upstream.request(input);
  } };
  let owner;
  await f.results.stop();
  const results = createDispatchResultsRuntime({
    dataDir: f.dataDir, quietMs: 1, retryDelayMs,
    globalEventHub: { subscribeEvent: () => () => {}, subscribeStatus: () => () => {} },
    buildOpenCodeUrl: () => { throw new Error('No collector host fallback'); },
    getOpenCodeAuthHeaders: () => ({}),
    resolveResultReceiver: async (id) => await owner.mainFor(id) ? owner.receiverFor(id) : undefined,
    resolveSessionBackend: async (id) => {
      const backend = await f.work.dispatchBackend(id);
      if (!backend) throw new BotServiceError('BOT_WORK_SCOPE_MISMATCH', 'Missing private result source.');
      return backend;
    },
  });
  cleanups.push(() => results.stop());
  const readBot = async (id) => bots.find((bot) => bot.id === id) ?? null;
  const build = () => {
    const work = createBotWorkSessions({ ...f.workOptions,
      listProjects: async () => { await control.beforeWorkProjects(); return f.projects; },
      mainFor: (sessionId) => owner.mainFor(sessionId),
      readBot: async (id) => {
        const bot = await readBot(id);
        if (!bot) throw new BotServiceError('BOT_PROJECT_ACCESS_REQUIRED', 'Missing fixture Bot.');
        return bot;
      },
    });
    owner = ownerFactory({ dataDir: f.dataDir, upstream, readBot,
      listProjects: async () => f.projects, select: async () => f.request.capture.selection,
      work, results, isSpaceSession: (id) => f.state.sessions.has(id) });
    f.state.nativeCheckouts = owner.nativeCheckouts;
    const current = owner;
    cleanups.push(() => current.stop());
    return current;
  };
  build();
  return { ...f, results, bots, control, calls, build, get owner() { return owner; } };
}
