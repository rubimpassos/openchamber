import { createBotWorkSessions } from './work-sessions.js';
import { createBotWorkSpacePlacement } from './work-space-placement.js';
import { createOwnerBotMainSessions } from './owner-main-sessions.js';
import { createAgentBotMainSessions } from '../agent-server/bot-service-main.js';
import { fixture as agentFixture } from '../agent-server/bot-service-main.test-support.js';
import { fixture as goalFixture } from './work-goal-lifecycle.test-support.js';
import { createBotWorkGoalQueues } from './work-queue-goals.js';
import { OpenChamberControlError } from '../openchamber-control/error.js';
import { vi } from 'vitest';

export async function fixture(createWork = createBotWorkSessions) {
  vi.unstubAllGlobals();
  const agent = await agentFixture();
  const f = await goalFixture();
  const readBot = async () => f.state.bot;
  const projects = [agent.project, f.project];
  f.state.bot.projects[agent.project.id] = 'read';
  const mains = createOwnerBotMainSessions({
    dataDir: f.dataDir, upstream: agent.upstream, readBot, listProjects: async () => projects,
    select: async () => agent.request.capture.selection,
  });
  const main = await mains.ensure(f.state.bot.id);
  const capture = (await mains.readyCaptures())[0];
  const execution = createAgentBotMainSessions(agent.upstream, {
    readCapture: async () => (await mains.readyCaptures())[0],
    resolveProject: async (id) => projects.find((project) => project.id === id),
    readBot,
  });
  // Private composition of the real main lock and its native execution reader.
  // The parent must expose this lock-scoped admission from the split owner.
  const withMainAdmission = (sessionId, operation) => mains.withCurrent(capture, async () => {
    const admit = async (id) => {
      const current = await execution.read(f.state.bot.id);
      if (id !== main.sessionId || current.archived
        || current.session.sessionId !== main.sessionId || current.session.createdAt !== main.createdAt) {
        throw new OpenChamberControlError('The current main refused.', 403, { code: 'BOT_MAIN_SESSION_MISMATCH' });
      }
      return main;
    };
    await admit(sessionId);
    return operation(admit);
  });
  const placement = createBotWorkSpacePlacement({ dataDir: f.dataDir, getSpacesHost: () => f.spacesHost });
  const workOptions = {
    dataDir: f.dataDir, separated: true, spacePlacement: placement, assertStarted: () => {},
    mainFor: async (id) => await mains.botFor(id) === f.state.bot.id ? { botId: f.state.bot.id, directory: main.directory } : null,
    readBot, listProjects: async () => projects, resolveProject: async () => f.project,
    clientFor: () => { throw new Error('Split queue host client must not run'); },
  };
  const work = createWork(workOptions);
  const prepared = await work.prepareSplitMainCreation({
    main: capture, sessionId: main.sessionId, callId: 'create-split',
    parameters: { projectId: f.project.id, prompt: 'Finish the calculator.' },
  }, f.project, true);
  const { creation } = prepared;
  const placed = await creation.place({
    directory: f.project.path, selection: { model: { providerID: 'granted', modelID: 'flash' } },
  });
  const sessionId = creation.allocation.sessionId;
  await creation.allocation.beforeCreate(placed.directory);
  f.state.sessions.set(sessionId, {
    id: sessionId, location: { directory: placed.directory }, model: { id: 'flash', providerID: 'granted' },
    metadata: {}, time: { created: 1 },
  });
  prepared.release();
  const listeners = new Set();
  const hub = { subscribeEvent: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    subscribeStatus: () => () => {} };
  const compose = () => {
    const owner = createWork(workOptions);
    const admitted = { ...owner, ...owner.splitQueueAdmission(withMainAdmission) };
    return createBotWorkGoalQueues({
      dataDir: f.dataDir, work: admitted, globalEventHub: hub, publishCapturedQueueUpdate: () => {},
    });
  };
  const auxiliary = async () => {
    const admitted = await work.prepareSplitAuxiliaryCreation({
      sessionId, callId: 'auxiliary', parameters: { projectId: f.project.id, prompt: 'Check the tests.', ownWork: true },
    }, async (id) => {
      if (id !== main.sessionId) return null;
      return main;
    });
    await admitted.creation.place({
      directory: f.project.path, selection: { model: { providerID: 'granted', modelID: 'flash' } },
    });
    const allocation = admitted.creation.allocation;
    await allocation.beforeCreate(placed.directory);
    f.state.sessions.set(allocation.sessionId, {
      id: allocation.sessionId, location: { directory: placed.directory }, model: { id: 'flash', providerID: 'granted' },
      metadata: {}, time: { created: 1 },
    });
    return allocation.sessionId;
  };
  return { ...f, sessionId, work, compose, auxiliary, main, mains, agent, withMainAdmission, projects };
}

export async function fittingLockControl(createWork = createBotWorkSessions) {
  const f = await fixture(createWork);
  const composed = f.compose();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.state.beforeGeneration = async () => { entered.resolve(); await release.promise; };
  const pending = composed.goals.apply(f.sessionId, f.command());
  const outcome = pending.then((value) => ({ value }), (error) => ({ error }));
  await entered.promise;
  const admission = f.work.splitQueueAdmission(f.withMainAdmission).withGoalAdmission(f.sessionId, async () => 'admitted');
  const timeout = AbortSignal.timeout(2_000);
  try {
    const expired = new Promise((_, reject) => timeout.addEventListener('abort', () => reject(timeout.reason), { once: true }));
    const admitted = await Promise.race([admission, expired]);
    release.resolve();
    return { admitted, outcome: await outcome };
  } finally {
    release.resolve();
    await outcome;
    await admission;
    await composed.stop();
  }
}
