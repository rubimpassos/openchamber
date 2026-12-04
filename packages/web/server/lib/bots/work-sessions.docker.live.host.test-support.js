import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from 'vitest';
import { createBotsHost } from './host.js';
import { createBotsConfig } from './config.js';
import { createProjectConfigRuntime } from '../projects/project-config.js';
import { createScheduledTasksRuntime } from '../scheduled-tasks/runtime.js';
import { createNotificationCenterRuntime, createNotificationCenterPersistence } from '../notifications/center.js';
import { createMessageQueueRuntime } from '../message-queue/runtime.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';

// The controlled owner HTTP peer remains outside this composition. Every Bot
// admission, inbox, artifact, event and lifecycle owner below is the real module.
export async function createLiveBotHost(options, cleanups) {
  const { common, projects, bot, sessionService, clientFor, getSpacesHost, failures } = options;
  const dataDir = common.dataDir;
  const projectConfigRuntime = createProjectConfigRuntime({
    fsPromises: fs, path, projectsDirPath: path.join(dataDir, 'projects'),
  });
  await createBotsConfig({ dataDir, projectConfigRuntime }).createDefinition(bot, 0);
  const broadcast = () => {};
  const center = createNotificationCenterRuntime({
    persistence: createNotificationCenterPersistence({ dataDir }), broadcast, saveDelayMs: 0,
  });
  let host;
  const queue = createMessageQueueRuntime({ ...common,
    globalEventHub: { subscribeEvent: () => () => {}, subscribeStatus: () => () => {} },
    assertBotDispatch: (input) => host.assertDispatch(input), broadcastGlobalUiEvent: broadcast,
  });
  const scheduler = createScheduledTasksRuntime({ ...common, projectConfigRuntime,
    listProjects: async () => projects, runBot: (...args) => host.runScheduled(...args),
    logger: { info() {}, warn: (...args) => failures.push(args.map(String).join(' ')) },
  });
  host = createBotsHost({ ...common, projectsDir: path.join(dataDir, 'projects'),
    chatsDir: path.join(dataDir, 'chats'), projectConfigRuntime, scheduledTasksRuntime: scheduler,
    listProjects: async () => projects, resolveProject: async () => projects[0],
    sessionService, readOnlySessionService: sessionService, clientFor, getSpacesHost,
    permissionAutoAcceptRuntime: { setSessionPolicy: async () => {} },
    sessionKnowledgeRuntime: { sync: async () => true, collect: async () => ({
      notes: [], plans: [], memory: { enabled: false, complete: true, global: [], project: [] },
    }) },
    readSessionDefaults: async () => ({ providerID: 'fixture', modelID: 'fixture-model', agent: 'build' }),
    messageQueueRuntime: queue, notificationCenter: center, notify: async () => {}, broadcast,
    getFixLoopRuntime: () => ({ createBotWatch: async () => {}, stopBotWatch: async () => {} }),
    fetchImpl: async () => { throw new Error('The live fixture has no external service provider'); },
    logger: { warn: (...args) => failures.push(args.map(String).join(' ')) },
  });
  cleanups.push(async () => {
    await host.stop();
    scheduler.stop();
    queue.stop();
    await queue.flush();
    await center.stop();
    expect(failures).toEqual([]);
  });
  expect(await host.start()).toEqual({ failures: [] });
  // Existing journey assertions inspect the same durable bindings, without
  // constructing a second chat owner or bypassing host admission.
  const chats = {
    ensureMain: host.runtime.ensureMain, proveNativeWork: host.proveNativeWork,
    work: {
      read: async (sessionId) => JSON.parse(await fs.readFile(path.join(dataDir, 'bots', 'work-sessions',
        `${digestMutationInput({ sessionId })}.json`), 'utf8')),
      dispatchBackend: host.resolveDispatchBackend,
    },
  };
  return { host, chats };
}
