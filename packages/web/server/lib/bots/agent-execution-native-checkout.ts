import { botBoundaryError } from '../agent-server/bot-service-contract.js';
import type { BotNativeCheckout, BotNativeCheckoutRequest } from '../agent-server/bot-service-native-checkout-contract.js';
import { registeredTransferProject } from '../agent-server/registered-transfer-project.js';
import type { ExecutionDependencies } from './agent-execution.types.js';
import type { NativeCheckoutBinding, NativeCheckoutRequest } from './production-worktree-contracts.js';
import { createNativeCheckoutOwner } from './production-worktree-owner.js';

export function createBotNativeCheckoutExecutionHandlers(deps: ExecutionDependencies) {
  const checkouts = createNativeCheckoutOwner(deps.dataDir);
  const requestFor = async (input: BotNativeCheckoutRequest): Promise<NativeCheckoutRequest> => {
    const settings = await deps.readSettings();
    const projects = deps.listProjects ? await deps.listProjects() : settings.projects ?? [];
    const matches = projects.filter((project) => project.id === input.projectId);
    const project = matches[0];
    if (matches.length !== 1 || !project) throw botBoundaryError('agent_project_unregistered', 403);
    const registered = await registeredTransferProject(project.path, async () => settings);
    if (registered.id !== input.projectId) throw botBoundaryError('agent_project_unregistered', 403);
    return { project: { id: input.projectId, path: registered.directory }, owner: input.owner };
  };
  const view = (binding: NativeCheckoutBinding): BotNativeCheckout => ({
    directory: binding.directory,
    source: { kind: 'native-bot-checkout', projectDirectory: binding.projectPath, projectId: binding.projectId,
      botId: binding.owner.botId, sessionId: binding.owner.sessionId },
  });
  return {
    'native-checkout-create': async (input: BotNativeCheckoutRequest) => view(await checkouts.create(await requestFor(input))),
    'native-checkout-resolve': async (input: BotNativeCheckoutRequest) => {
      const binding = await checkouts.resolve(await requestFor(input));
      return binding ? view(binding) : null;
    },
  };
}
