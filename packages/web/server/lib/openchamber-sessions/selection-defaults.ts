import { z } from 'zod';
import type { AgentInfo, ModelInfo } from '@opencode/client';
import { asNonEmptyString } from '../shared/guards.js';
import { isAutoModel } from '../routing/defaults.js';
import { CHATS_SCOPE_PUBLIC_ID, readChatsDefaults } from '../scheduled-tasks/chats-scope.js';
import { OpenChamberControlError } from '../openchamber-control/error.js';
import { splitModel } from './requested-model.js';
import type { fetchSelectionInputs } from './selection-inputs.js';
import type { ModelSelection } from './prompt-dispatch.js';

export interface SessionSelectionSettings {
  readonly projects?: unknown;
  readonly defaultAgent?: unknown;
  readonly defaultModel?: unknown;
  readonly defaultVariant?: unknown;
  readonly chatsDefaultAgent?: unknown; readonly chatsDefaultModel?: unknown; readonly chatsDefaultVariant?: unknown;
  readonly lastUsedEfforts?: unknown;
  readonly hiddenModels?: unknown;
  readonly lastSelectedModel?: unknown;
}
interface ProjectFields { id?: unknown; path?: unknown; defaultAgent?: unknown; defaultModel?: unknown; defaultVariant?: unknown }
interface ModelFields { providerID?: unknown; modelID?: unknown }
const isText = (value: unknown): value is string => typeof value === 'string';
const isList = (value: unknown): value is unknown[] => Array.isArray(value);
const asList = <T>(value: readonly T[] | null | undefined): readonly T[] => Array.isArray(value) ? value : [];
const hasProjectFields = (value: unknown): value is ProjectFields => value !== null && value !== undefined;
const hasModelFields = (value: unknown): value is ModelFields => value !== null && value !== undefined;
const hasEffortEntries = (value: unknown): value is Record<string, unknown> => value !== null && value !== undefined;
const hasText = (value: unknown): value is string => Boolean(asNonEmptyString(value));
const FALLBACK_PROVIDER_ID = 'opencode';
const FALLBACK_MODEL_ID = 'big-pickle';

export const isPrimaryAgentMode = (mode: AgentInfo['mode']) => !mode || mode === 'primary' || mode === 'all';
export const findCatalogModel = (models: readonly ModelInfo[], providerID: string, ref: string) => {
  const ofProvider = models.filter((model) => model?.providerID === providerID);
  return ofProvider.find((model) => model?.id === ref)
    || ofProvider.find((model) => model?.modelID === ref)
    || null;
};
const isMissingFromCatalog = (models: readonly ModelInfo[], model: ModelSelection) => {
  if (models.length === 0 || isAutoModel(model)) return false;
  const entry = findCatalogModel(models, model.providerID, model.modelID);
  return !entry || entry.enabled === false;
};
export const resolveVariant = (models: readonly ModelInfo[], providerID: string, modelID: string, variant: string | null | undefined) => {
  const normalized = asNonEmptyString(variant);
  if (!normalized) return undefined;
  const model = findCatalogModel(models, providerID, modelID);
  if (!model) return normalized;
  return asList(model.variants).some((entry) => entry?.id === normalized) ? normalized : undefined;
};
const findAgentBySetting = (agents: readonly AgentInfo[] | null, wantedName: string | null | undefined) => {
  const wanted = asNonEmptyString(wantedName)?.toLowerCase();
  if (!wanted) return null;
  if (agents === null) throw new TypeError("Cannot read properties of null (reading 'find')");
  return agents.find((agent) => agent?.id === wantedName)
    || agents.find((agent) => isText(agent?.name) && agent.name.toLowerCase() === wanted)
    || agents.find((agent) => isText(agent?.id) && agent.id.toLowerCase() === wanted)
    || null;
};
export const resolveSelectionVariant = ({
  settings, projectDefaults, agents, agentName, models, providerID, modelID,
}: {
  settings: SessionSelectionSettings | null;
  projectDefaults: ReturnType<typeof resolveProjectDefaults>;
  agents: readonly AgentInfo[] | null;
  agentName: string | null | undefined;
  models: readonly ModelInfo[];
  providerID: string;
  modelID: string;
}) => {
  const model = findCatalogModel(models, providerID, modelID);
  if (!model) return undefined;
  const offered = asList(model.variants)
    .map((entry) => asNonEmptyString(entry?.id))
    .filter((value) => value !== null);
  if (offered.length === 0) return undefined;
  const agent = findAgentBySetting(agents, agentName);
  const agentModel = agent?.model;
  const agentVariant = agentModel?.providerID === providerID && agentModel?.id === modelID
    ? agentModel.variant : undefined;
  const projectDefaultModel = splitModel(projectDefaults?.defaultModel);
  const settingsDefaultModel = splitModel(asNonEmptyString(settings?.defaultModel));
  const isThisModel = (candidate: ModelSelection | null) => candidate?.providerID === providerID && candidate.modelID === modelID;
  const settingsVariant = isThisModel(settingsDefaultModel) ? settings?.defaultVariant ?? undefined : undefined;
  const scopeVariant = isThisModel(projectDefaultModel) ? projectDefaults?.defaultVariant ?? undefined : undefined;
  const remembered = hasEffortEntries(settings?.lastUsedEfforts) ? settings.lastUsedEfforts[`${providerID}/${modelID}`] : undefined;
  const sources = !isThisModel(projectDefaultModel) ? [agentVariant, settingsVariant, remembered]
    : scopeVariant === undefined ? [agentVariant, remembered, settingsVariant] : [agentVariant, scopeVariant, remembered];
  for (const source of sources) {
    if (source === null) return null;
    const parsed = z.enum(offered).safeParse(source);
    if (parsed.success) return parsed.data;
  }
  return undefined;
};
const isModelHidden = (hiddenModels: readonly unknown[], providerID: string, modelID: string) => hiddenModels.some(
  (hidden) => hasModelFields(hidden) && hidden.providerID === providerID && hidden.modelID === modelID,
);
const resolveFallbackModel = (models: readonly ModelInfo[], hiddenModels: readonly unknown[]) => {
  const isVisible = (providerID: string, modelID: string) => !isModelHidden(hiddenModels, providerID, modelID);
  const candidates = models.filter(
    (entry) => asNonEmptyString(entry?.providerID) && asNonEmptyString(entry?.id),
  );
  const bigPickle = findCatalogModel(candidates, FALLBACK_PROVIDER_ID, FALLBACK_MODEL_ID);
  const pick = (bigPickle && isVisible(bigPickle.providerID, bigPickle.id) ? bigPickle : null)
    || candidates.find((entry) => isVisible(entry.providerID, entry.id))
    || bigPickle
    || candidates[0];
  return pick ? { providerID: pick.providerID, modelID: pick.id } : null;
};
export const resolveProjectDefaults = (settings: SessionSelectionSettings | null, directory: string, projectId: string | undefined) => {
  if (projectId === CHATS_SCOPE_PUBLIC_ID) return readChatsDefaults(settings);
  const projects: readonly unknown[] = Array.isArray(settings?.projects) ? settings.projects : [];
  const matchedProject = projects.find((entry) => hasProjectFields(entry) && (projectId ? entry.id === projectId : entry.path === directory)) || null;
  const project = hasProjectFields(matchedProject) ? matchedProject : undefined;
  return {
    defaultAgent: asNonEmptyString(project?.defaultAgent),
    defaultModel: asNonEmptyString(project?.defaultModel),
    defaultVariant: asNonEmptyString(project?.defaultVariant),
  };
};
export const resolveDefaultSelection = ({ agents, models, settings, projectDefaults, config, autoAvailable, requireDefaultAgent }: {
  agents: readonly AgentInfo[];
  models: readonly ModelInfo[];
  settings: SessionSelectionSettings | null;
  projectDefaults: ReturnType<typeof resolveProjectDefaults>;
  config: NonNullable<Awaited<ReturnType<typeof fetchSelectionInputs>>['config']>;
  autoAvailable: boolean;
  requireDefaultAgent: boolean;
}) => {
  const primaryAgents = agents.filter((agent) => isPrimaryAgentMode(agent?.mode) && agent?.hidden !== true);
  let resolvedAgent: AgentInfo | null = null;
  const projectDefaultAgent = asNonEmptyString(projectDefaults?.defaultAgent);
  const settingsDefaultAgent = asNonEmptyString(settings?.defaultAgent);
  const opencodeDefaultAgent = config.defaultAgent;
  const opencodeDefaultModel = config.defaultModel;
  const configuredAgent = projectDefaultAgent || settingsDefaultAgent || opencodeDefaultAgent;
  if (requireDefaultAgent && configuredAgent && !findAgentBySetting(agents, configuredAgent)) {
    throw new OpenChamberControlError(`Configured agent '${configuredAgent}' is not available in this directory. Update the default agent in the project, Chats or global settings, or in OpenCode config, or pass an explicit agent.`, 503);
  }
  if (projectDefaultAgent) resolvedAgent = findAgentBySetting(agents, projectDefaultAgent);
  if (!resolvedAgent && settingsDefaultAgent) resolvedAgent = findAgentBySetting(agents, settingsDefaultAgent);
  if (!resolvedAgent && opencodeDefaultAgent) {
    const candidate = agents.find((entry) => entry?.id === opencodeDefaultAgent) || null;
    if (candidate && isPrimaryAgentMode(candidate.mode) && candidate.hidden !== true) {
      resolvedAgent = candidate;
    }
  }
  if (!resolvedAgent) {
    resolvedAgent = primaryAgents.find((agent) => agent?.id === 'build') || primaryAgents[0] || agents[0] || null;
  }
  let model: ModelSelection | null = null;
  let variant: string | undefined;
  const projectDefaultModel = splitModel(projectDefaults?.defaultModel);
  const settingsDefaultModel = splitModel(asNonEmptyString(settings?.defaultModel));
  const runnable = (candidate: ModelSelection | null): candidate is ModelSelection => !!candidate && !isMissingFromCatalog(models, candidate);
  if (runnable(projectDefaultModel)) {
    model = projectDefaultModel;
    variant = resolveVariant(models, model.providerID, model.modelID, projectDefaults?.defaultVariant);
  }
  if (!model && runnable(settingsDefaultModel)) {
    model = settingsDefaultModel;
    variant = resolveVariant(models, model.providerID, model.modelID, asNonEmptyString(settings?.defaultVariant));
  }
  const agentModel = resolvedAgent?.model;
  if (!model && hasText(agentModel?.providerID) && hasText(agentModel?.id)
    && runnable({ providerID: agentModel.providerID, modelID: agentModel.id })) {
    model = { providerID: agentModel.providerID, modelID: agentModel.id };
    variant = resolveVariant(models, model.providerID, model.modelID, agentModel.variant);
  }
  if (!model && opencodeDefaultModel && runnable(opencodeDefaultModel)) {
    model = { providerID: opencodeDefaultModel.providerID, modelID: opencodeDefaultModel.modelID };
    variant = resolveVariant(models, model.providerID, model.modelID, opencodeDefaultModel.variant);
  }
  const hiddenModels = isList(settings?.hiddenModels) ? settings.hiddenModels : [];
  const lastSelectedModel = splitModel(asNonEmptyString(settings?.lastSelectedModel));
  if (!model && runnable(lastSelectedModel)
    && !isModelHidden(hiddenModels, lastSelectedModel.providerID, lastSelectedModel.modelID)
    && (autoAvailable || !isAutoModel(lastSelectedModel))) {
    model = lastSelectedModel;
  }
  if (!model) model = resolveFallbackModel(models, hiddenModels);
  return { agent: resolvedAgent?.id, model, variant };
};
export const resolveNamedAgentModel = (agents: readonly AgentInfo[], agentID: string, models: readonly ModelInfo[]) => {
  const bound = agents.find((entry) => entry?.id === agentID)?.model;
  if (!hasText(bound?.providerID) || !hasText(bound?.id)) return null;
  const model = { providerID: bound.providerID, modelID: bound.id };
  return { model, variant: resolveVariant(models, model.providerID, model.modelID, bound.variant) };
};
