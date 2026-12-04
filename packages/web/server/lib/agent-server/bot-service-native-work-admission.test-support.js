import { fixture } from '../bots/split-owner-agent.test-support.js';
import { createOwnerBotMainSessions } from '../bots/owner-main-sessions.js';
import { createAgentBotNativeWorkAdmission } from './bot-service-native-work-admission.js';
import { botBoundaryError } from './bot-service-contract.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';

export async function followUpFixture({ acknowledge = true, dropPrompt = false } = {}) {
  const f = await fixture();
  f.state.acknowledge = acknowledge;
  f.state.dropPrompt = dropPrompt;
  const { outcome } = await f.start({ prompt: 'Read the project.' });
  await f.owner.recover();
  await f.owner.drain();
  const creationOutcome = await outcome;
  const execution = f.requests.findLast(({ operation }) => operation === 'native-work-create');
  if (!execution) throw new TypeError('Expected native work creation attempt');
  const allocation = execution.input;
  const target = { sessionId: allocation.owner.sessionId, directory: f.project.path };
  const mains = createOwnerBotMainSessions({
    dataDir: f.dataDir, upstream: f.upstream, readBot: async () => f.bot,
    listProjects: async () => f.projects, select: async () => f.request.capture.selection,
  });
  const admission = {
    isSpaceSession: (id) => f.state.spaces.has(id),
    withCurrent: async (sessionId, operation) => {
      const binding = await f.work.read(sessionId);
      const main = binding && (await mains.readyCaptures()).find((entry) =>
        entry.capture.botId === binding.botId && entry.capture.session.sessionId === binding.mainSessionId);
      if (!main) throw botBoundaryError('BOT_WORK_RECEIPT_REQUIRED', 409);
      return mains.withCurrent(main, async () => {
        const work = await f.work.read(sessionId);
        const projects = f.projects.filter((entry) => entry.id === work?.projectId);
        const setups = f.projects.filter((entry) => entry.id === main.projectId);
        const project = projects[0];
        const setupProject = setups[0];
        if (!work || projects.length !== 1 || setups.length !== 1 || !project || !setupProject) {
          throw botBoundaryError('BOT_PROJECT_ACCESS_REQUIRED', 403);
        }
        return operation({ work, main, bot: f.bot, project, setupProject });
      });
    },
  };
  const wire = { ...target, main: allocation.request.main,
    setupProjectRegistration: digestMutationInput({ id: f.projects[0].id, path: f.projects[0].path }),
    projectId: allocation.request.parameters.projectId, projectRegistration: allocation.projectRegistration };
  return { ...f, creationOutcome, target, wire, allocation, admission,
    adapter: createAgentBotNativeWorkAdmission(f.upstream, admission) };
}
