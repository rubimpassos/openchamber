import { afterEach, vi } from 'vitest';
import { fixture } from './work-goal-lifecycle.test-support.js';
import { createBotWorkGoalQueues } from './work-queue-goals.js';
import { createGlobalMessageStreamHub } from '../event-stream/global-hub.js';
import { assistantRecord } from '../session-goal/runtime.fixture.js';
import { createMessageQueueRuntime } from '../message-queue/runtime.js';

const owners = [];
afterEach(async () => {
  for (const f of owners.splice(0)) { await f.close(); }
  vi.useRealTimers();
});

export function configureQueueGoalPeer(f) {
  const synthetics = new Map();
  const commands = [];
  const faults = { synthetic: false, objectiveStatus: null };
  let promptSequence = 0;
  const { state } = f;
  state.respond = async ({ route, method, body }) => {
    if (route.endsWith('/prompt') && !body.id) body.id = `msg_queue${++promptSequence}`;
    if (route.startsWith('/api/goals/objective/') && method === 'PUT' && faults.objectiveStatus) {
      return { status: faults.objectiveStatus, body: { error: 'Objective access refused' } };
    }
    if (route === '/api/session-knowledge/sync') return { status: 200, body: { synced: true } };
    if (route === '/api/command') return { status: 200, body: { data: [{ name: 'calculate' }] } };
    if (route.endsWith('/command') && method === 'POST') {
      commands.push(body);
      state.active[f.sessionId] = { type: 'busy' };
      return { status: 204 };
    }
    const match = /^\/api\/session\/([^/]+)\/(model|agent|synthetic)$/.exec(route);
    if (method !== 'POST' || !match) return null;
    const session = state.sessions.get(match[1]);
    switch (match[2]) {
      case 'model': session.model = body.model; break;
      case 'agent': session.agent = body.agent; break;
      case 'synthetic':
        if (faults.synthetic) return { status: 503, body: { error: 'Synthetic unavailable' } };
        synthetics.set(body.id, body); break;
      default: throw new Error('Unexpected queue operation');
    }
    return { status: 204 };
  };
  state.beforePrompt = async () => { state.active[f.sessionId] = { type: 'busy' }; };
  return { synthetics, commands, faults };
}

export async function queueGoalFixture(create = createBotWorkGoalQueues) {
  const f = await fixture();
  const { state } = f;
  const events = createGlobalMessageStreamHub({
    buildOpenCodeUrl: () => { throw new Error('No upstream event connection'); },
    getOpenCodeAuthHeaders: () => ({}), deltaCoalesceWindowMs: 0,
  });
  f.state.active[f.sessionId] = { type: 'busy' };
  const { synthetics, commands, faults } = configureQueueGoalPeer(f);
  const updates = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const makeOwner = () => create({
    dataDir: f.dataDir, work: f.work, globalEventHub: events,
    timing: { idleQuietMs: 1, kickoffQuietMs: 1, recheckMs: 1_000 },
    onGoalChanged: (sessionId) => state.onGoalChanged?.(sessionId),
    publishCapturedQueueUpdate: ({ event }) => updates.push(event),
  });
  const ordinary = createMessageQueueRuntime({
    dataDir: `${f.dataDir}/ordinary-space`, globalEventHub: events, isDeliveryHeld: () => true,
    buildOpenCodeUrl: () => { throw new Error('The held ordinary queue cannot dispatch'); },
    getOpenCodeAuthHeaders: () => ({}),
  });
  await ordinary.load();
  let owner = makeOwner();
  await owner.start();
  let sequence = 0;
  const emit = (type = 'session.execution.succeeded', context = {}) => {
    events.injectEvent({
      payload: { id: `queue-event-${++sequence}`, type, created: Date.now(),
        data: { sessionID: f.sessionId }, durable: { aggregateID: f.sessionId, seq: sequence } },
      directory: f.directory, spaceId: state.spaces[0].id, ...context,
    });
  };
  const queue = () => owner.queues.forSession(f.sessionId);
  const flush = async () => {
    await vi.advanceTimersByTimeAsync(500);
    await (await queue()).drain();
    await owner.drain();
  };
  const completed = (text = 'The calculator handles positive values; zero still needs verification.') => {
    const report = assistantRecord({
      sessionID: f.sessionId, model: { providerID: 'granted', id: 'flash' },
      content: [{ type: 'text', text }],
      time: { created: Date.now() + 1, completed: Date.now() + 2 },
    });
    state.messages.set(f.sessionId, [report]);
    delete state.active[f.sessionId];
    return report;
  };
  const result = {
    ...f, events, updates, synthetics, commands, faults, ordinary, queue, flush, emit, completed,
    get composition() { return owner; },
    enqueue: async (text, goal = { tokenBudget: null }) => {
      const queueOwner = await queue();
      const input = { content: text, text, attachments: [], context: [],
        sendConfig: { providerID: 'granted', modelID: 'flash' } };
      if (goal) input.goal = goal;
      return queueOwner.enqueue(f.sessionId, f.directory, input);
    },
    async idle() { delete state.active[f.sessionId]; emit(); await flush(); },
    async reopen() { await owner.stop(); owner = makeOwner(); await owner.start(); },
    async close() { await owner.stop(); ordinary.stop(); await ordinary.drain(); events.stop(); },
  };
  owners.push(result);
  return result;
}
