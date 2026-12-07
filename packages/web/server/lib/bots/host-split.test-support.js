import { fixture as placedFixture } from './split-work-create.test-support.js';
import { cleanups } from '../agent-server/bot-service-main.test-support.js';
import { createHostFixture } from './host.test-support.js';
import { createBotWorkSpacePlacement } from './work-space-placement.js';
import { createAgentBotServices } from '../agent-server/bot-services.js';
import { createSplitBotResults } from './split-results.js';
import { createBotsConfig } from './config.js';

export async function fixture({ nativeCheckout = false, withWorkInbox = false, splitMain = true, workQueueHub, onBroadcast, logger } = {}) {
  let getSpacesHost;
  const f = await placedFixture({ nativeCheckout, withWorkInbox, placementFactory: (options) => {
    getSpacesHost = options.getSpacesHost;
    return createBotWorkSpacePlacement(options);
  } });
  await f.results.stop();
  const reply = f.controls.reply;
  f.controls.reply = (operation, input) => operation.startsWith('main-')
    ? reply(operation, input) : f.execution.execute(operation, input);
  let results;
  const hostOptions = {
    repositoryFixture: { root: f.root, dataDir: f.dataDir, project: f.project },
    getSpacesHost, executionServices: createAgentBotServices(f.upstream), workQueueHub, onBroadcast, logger,
  };
  if (splitMain) hostOptions.splitMain = { upstream: f.upstream, isSpaceSession: (id) => f.state.sessions.has(id),
    results: (owners) => { results = createSplitBotResults({ ...owners, dataDir: f.dataDir }); return results; } };
  const h = await createHostFixture(hostOptions);
  const host = h.host;
  cleanups.push(() => h.close());
  const config = createBotsConfig({ dataDir: f.dataDir, projectConfigRuntime: h.projectConfigRuntime });
  const current = await config.readDefinitions([f.project.id]);
  await config.saveDefinitions([f.bot], current.revision);
  const updateBot = async (change) => {
    const current = await config.readDefinitions([f.project.id]);
    await config.saveDefinitions(current.definitions.map((bot) => bot.id === f.bot.id ? change(bot) : bot), current.revision);
  };
  const inboxPages = () => f.requests.filter(({ operation }) => operation === 'main-create-pending').length;
  return { ...f, h, host, getSpacesHost, get results() { return results; }, inboxPages, updateBot };
}
