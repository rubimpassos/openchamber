import { asNonEmptyString } from '../shared/guards.js';
import { isAutoModel } from '../routing/defaults.js';
import { OpenChamberControlError } from '../openchamber-control/error.js';
import { SessionSelectionError } from './prompt-dispatch.js';
import type { SessionSelectionInput } from './prompt-dispatch.js';
import type { SessionClient } from './opencode-client-contract.js';
import { fetchSelectionInputs } from './selection-inputs.js';
import { splitModel } from './requested-model.js';
import {
  findCatalogModel, isPrimaryAgentMode, resolveVariant, resolveProjectDefaults,
  resolveDefaultSelection, resolveNamedAgentModel, resolveSelectionVariant,
} from './selection-defaults.js';
import type { SessionSelectionSettings } from './selection-defaults.js';

type SettingsScope = Pick<SessionSelectionInput, 'directory' | 'projectId'>;
type SelectionOwners = {
  readonly clientFor: (directory: string) => SessionClient;
  readonly readSettings: (scope: SettingsScope) => Promise<SessionSelectionSettings | null>;
  readonly isAutoReady?: (() => Promise<boolean>) | null;
};
type ValidationInput = Pick<SessionSelectionInput, 'directory' | 'requestedModel' | 'requestedAgent' | 'requestedVariant'> & {
  readonly projectId?: string;
  readonly requireModelMatch?: boolean;
};
export const sessionSelectionOf = (session: {
  readonly model?: { readonly providerID?: unknown; readonly id?: unknown; readonly variant?: unknown } | null;
  readonly agent?: unknown;
} | null | undefined) => {
  const providerID = asNonEmptyString(session?.model?.providerID);
  const modelID = asNonEmptyString(session?.model?.id);
  return {
    model: providerID && modelID ? { providerID, modelID } : null,
    agent: asNonEmptyString(session?.agent),
    variant: asNonEmptyString(session?.model?.variant),
  };
};

const fetchSessionSelection = async ({ client, sessionID }: { client: SessionClient; sessionID: string }) => {
  try {
    return sessionSelectionOf(await client.session.get({ sessionID }));
  } catch {
    return null;
  }
};

export function createSessionSelection({ clientFor, readSettings, isAutoReady = null }: SelectionOwners) {
  const validateRequestedSelection = async ({
    directory, projectId, requestedModel, requestedAgent, requestedVariant, requireModelMatch = false,
  }: ValidationInput) => {
    if (!requestedModel && !requestedAgent && !requestedVariant) return requestedModel;
    const { models, agents, notReadyReason } = await fetchSelectionInputs({
      client: clientFor(directory),
      readSettingsFromDiskMigrated: () => readSettings({ directory, projectId }),
    });
    if (requestedAgent && agents && agents.length > 0) {
      const agent = agents.find((entry) => entry?.id === requestedAgent) || null;
      if (!agent && notReadyReason) {
        throw new SessionSelectionError(`Session selection is not ready: ${notReadyReason}`, 503);
      }
      if (!agent) {
        throw new SessionSelectionError(`Unknown agent '${requestedAgent}' for ${directory}`, 400);
      }
      if (!isPrimaryAgentMode(agent.mode)) {
        throw new SessionSelectionError(`Agent '${requestedAgent}' is a subagent and cannot receive a prompt directly`, 400);
      }
    }
    if (requestedModel && requireModelMatch && models.length === 0) throw new SessionSelectionError(`Session selection is not ready: ${notReadyReason ?? 'the model catalog is unavailable'}`, 503);
    if (requestedModel && models.length > 0) {
      const entry = findCatalogModel(models, requestedModel.providerID, requestedModel.modelID);
      if (!entry) {
        throw new SessionSelectionError(`Unknown model '${requestedModel.providerID}/${requestedModel.modelID}' for ${directory}`, 400);
      }
      if (requestedVariant && !resolveVariant(models, requestedModel.providerID, requestedModel.modelID, requestedVariant)) {
        throw new SessionSelectionError(`Unknown variant '${requestedVariant}' for model '${requestedModel.providerID}/${requestedModel.modelID}'`, 400);
      }
      return { providerID: entry.providerID, modelID: entry.id };
    }
    return requestedModel;
  };
  const selectForSession = async ({
    client, sessionID, directory, projectId, requestedModel, requestedAgent, requestedVariant, reuseSessionSelection = false,
  }: SessionSelectionInput) => {
    let model = requestedModel;
    let agent = requestedAgent;
    let variant = requestedVariant, reusedModel = false;
    let selectionInputs: Awaited<ReturnType<typeof fetchSelectionInputs<SessionSelectionSettings | null>>> | null = null;
    const readSelectionInputs = async () => {
      selectionInputs ??= await fetchSelectionInputs({
        client, readSettingsFromDiskMigrated: () => readSettings({ directory, projectId }), waitForAgents: !model || !agent,
      });
      return selectionInputs;
    };
    if (reuseSessionSelection && (!model || !agent)) {
      if (sessionID === undefined) throw new Error('Session selection requires a session id');
      const previous = await fetchSessionSelection({ client, sessionID });
      if (previous) {
        if (!model && previous.model) {
          [model, reusedModel] = [previous.model, true];
          if (variant == null) variant = previous.variant ?? undefined;
        }
        if (!agent && previous.agent) agent = previous.agent;
      }
    }
    if (!model || !agent) {
      const inputs = await readSelectionInputs();
      if (inputs.notReadyReason) {
        throw new OpenChamberControlError(`Session selection is not ready: ${inputs.notReadyReason}`, 503);
      }
      if (!inputs.agents || !inputs.agents.length || inputs.config === null) {
        throw new OpenChamberControlError('Session selection is not ready: agent configuration is unavailable', 503);
      }
      if (agent && !inputs.agents.some((entry) => entry?.id === agent)) {
        throw new OpenChamberControlError(`Agent '${agent}' is not available in this directory`, 503);
      }
      if (!model && agent) {
        const named = resolveNamedAgentModel(inputs.agents, agent, inputs.models);
        if (named) {
          model = named.model;
          if (variant == null) variant = named.variant;
        }
      }
      if (!model || !agent) {
        const autoAvailable = isAutoModel(splitModel(asNonEmptyString(inputs.settings?.lastSelectedModel)))
          && isAutoReady !== null
          && await isAutoReady().catch(() => false);
        const defaults = resolveDefaultSelection({
          ...inputs, agents: inputs.agents,
          projectDefaults: resolveProjectDefaults(inputs.settings, directory, projectId),
          autoAvailable, requireDefaultAgent: !agent,
        });
        if (!model) {
          model = defaults.model;
          if (variant == null) variant = defaults.variant;
        }
        agent = agent || defaults.agent;
      }
    }
    if (!model) {
      const error = Object.assign(new Error('No model is configured or available for the requested directory'), { statusCode: 400 });
      throw error;
    }
    if (variant == null && !isAutoModel(model) && !reusedModel) {
      try {
        const inputs = await readSelectionInputs();
        variant = resolveSelectionVariant({
          settings: inputs.settings, projectDefaults: resolveProjectDefaults(inputs.settings, directory, projectId),
          agents: inputs.agents, agentName: agent, models: inputs.models, providerID: model.providerID, modelID: model.modelID,
        });
      } catch {
        void 0;
      }
    }
    return { model, agent, variant };
  };
  return { validateRequestedSelection, selectForSession };
}
