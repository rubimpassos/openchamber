import { botBoundaryError } from '../agent-server/bot-service-contract.js';
import type { BotServiceInput } from '../agent-server/bot-service-contract.js';
import { registeredTransferProject } from '../agent-server/registered-transfer-project.js';
import { createSessionSelection } from '../openchamber-sessions/selection.js';
import { isAutoModel } from '../routing/defaults.js';
import type { ExecutionDependencies } from './agent-execution.types.js';
import type { BotServiceReply } from '../agent-server/bot-service-contract.js';

export async function selectBotExecutionSession(deps: ExecutionDependencies, input: BotServiceInput<'session-select'>) {
  const settings = await deps.readSettings();
  const projects = deps.listProjects ? await deps.listProjects() : settings.projects ?? [];
  const matches = projects.filter((project) => project.id === input.projectId);
  const project = matches[0];
  if (matches.length !== 1 || !project) throw botBoundaryError('agent_project_unregistered', 403);
  const registered = await registeredTransferProject(project.path, async () => settings);
  if (registered.id !== input.projectId) throw botBoundaryError('agent_project_unregistered', 403);
  const directory = registered.directory;
  const client = deps.clientFor(directory);
  const policy = createSessionSelection({ clientFor: () => client, readSettings: async () => settings });
  const requested = { directory, projectId: input.projectId, requestedModel: input.model ?? null,
    requestedAgent: input.agent, requestedVariant: input.variant };
  if (isAutoModel(requested.requestedModel)) throw botBoundaryError('BOT_SELECTION_CONCRETE_MODEL_REQUIRED', 400);
  const requestedModel = await policy.validateRequestedSelection({ ...requested, requireModelMatch: true });
  const selected = await policy.selectForSession({ ...requested, client, requestedModel });
  if (isAutoModel(selected.model)) throw botBoundaryError('BOT_SELECTION_CONCRETE_MODEL_REQUIRED', 400);
  const model = await policy.validateRequestedSelection({ directory, projectId: input.projectId,
    requestedModel: selected.model, requestedAgent: selected.agent, requestedVariant: selected.variant, requireModelMatch: true });
  if (!model || !selected.agent) throw botBoundaryError('BOT_SELECTION_UNAVAILABLE', 503);
  const agents = await client.agent.list(undefined, { signal: AbortSignal.timeout(10_000) }).catch((cause: unknown) => {
    throw Object.assign(botBoundaryError('BOT_SELECTION_UNAVAILABLE', 503), { cause });
  });
  if (!agents.data?.some((agent) => agent.id === selected.agent)) throw botBoundaryError('BOT_SELECTION_UNAVAILABLE', 503);
  const selection: BotServiceReply<'session-select'>['selection'] = { ...model, agent: selected.agent };
  if (selected.variant) selection.variant = selected.variant;
  return { projectId: input.projectId, selection };
}
