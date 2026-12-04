import fs from 'node:fs';
import os from 'os';
import path from 'path';
import type { ModelInfo } from '@opencode/client';
import type { SmallModelRef } from './client.js';
import type { DescribeOptions, GenerationOptions, ModelLimits, ResolvedModel, SmallModelClient, SmallModelGenerationAdmission, SmallModelSettings } from './contracts.js';
import { generateResolvedText, getModelInputCharBudget } from './generation.js';
import { readMergedSettingsSync } from '../settings/settings-files.js';
import { asNonEmptyString, isFunction } from '../shared/guards.js';
import {
  findModelInfo,
  getConfiguredSmallModelRef,
  getDefaultModelInfo,
  getSmallModelClient,
  getTrustRefusal,
  isLocalModelEndpoint,
  listModelInfos,
  listProviderInfos,
  resolveModelVariant,
} from './client.js';

export type { DescribeOptions, GenerationOptions, GeneratedTextResult, ModelLimits, SmallModelGenerationAdmission, SmallModelGenerationAttempt, SmallModelSettings } from './contracts.js';
export { generationBudgetMs, getModelInputCharBudget, setUnavailableRetryDelaysForTest, SmallModelAdmissionRefusedError } from './generation.js';

interface ResolutionOptions {
  client: NonNullable<ReturnType<typeof getSmallModelClient>>;
  directory: string | undefined;
  model?: unknown;
  variant?: unknown;
  preferredProviderID?: unknown;
  preferredModelID?: unknown;
}

interface BackendDependencies {
  readonly getClient: typeof getSmallModelClient;
  readonly readSettings: () => SmallModelSettings;
  readonly readModelInfos: typeof listModelInfos;
  readonly admitGeneration: SmallModelGenerationAdmission | undefined;
}

type TextModelCandidate = Partial<Omit<ModelInfo, 'id'>> & { id: unknown };

const isString = (value: unknown): value is string => typeof value === 'string';
const hasProviderFields = (value: unknown): value is { providerID?: unknown; settings?: unknown } =>
  value !== null && value !== undefined;
const hasAPIKey = (value: unknown): value is { apiKey?: unknown } =>
  value !== null && value !== undefined;

const OPENCHAMBER_SETTINGS_FILE = path.join(
  process.env.OPENCHAMBER_DATA_DIR
    ? path.resolve(process.env.OPENCHAMBER_DATA_DIR)
    : path.join(os.homedir(), '.config', 'openchamber'),
  'settings.json',
);

const defaultBackend: BackendDependencies = {
  getClient: getSmallModelClient,
  readSettings: () => readMergedSettingsSync({ fs, path, settingsFilePath: OPENCHAMBER_SETTINGS_FILE }),
  readModelInfos: listModelInfos,
  admitGeneration: undefined,
};

const readSmallModelSettingsOverride = (settings: SmallModelSettings) => {
  if (settings.smallModelUseDefault !== false) return null;
  const model = parseModelRef(asNonEmptyString(settings.smallModelOverride));
  if (!model) return null;
  const variant = asNonEmptyString(settings.smallModelVariant);
  if (variant) model.variant = variant;
  return model;
};

export function parseModelRef(value: string | null | undefined): SmallModelRef | null {
  if (!isString(value)) return null;
  const trimmed = value.trim();
  const slash = trimmed.indexOf('/');
  if (slash <= 0 || slash === trimmed.length - 1) return null;
  return {
    providerID: trimmed.slice(0, slash),
    modelID: trimmed.slice(slash + 1),
  };
}

export const SMALL_MODEL_TIER_PRIORITY = ['flash-lite', 'flash', 'luna', 'haiku'];

export const smallModelTierOf = (model: Pick<TextModelCandidate, 'family' | 'id'> | null | undefined) => {
  const name = `${model?.family ?? ''} ${model?.id ?? ''}`.toLowerCase().replaceAll('_', '-');
  return SMALL_MODEL_TIER_PRIORITY.find((tier) => name.includes(tier)) ?? null;
};

export const pickSmallModelInProvider = <ProviderID>(models: ModelInfo[], providerID: ProviderID) => pickSmallModel(models, (model) => model.providerID === providerID);

const ZEN_ANONYMOUS_API_KEY = 'public';
const isAnonymousZenModel = (model: unknown): model is { providerID: 'opencode'; settings: { apiKey: 'public' } } => {
  if (!hasProviderFields(model) || model.providerID !== 'opencode') return false;
  const settings = model.settings;
  return hasAPIKey(settings) && settings.apiKey === ZEN_ANONYMOUS_API_KEY;
};

const isUsableTextModel = (model: TextModelCandidate) => model.enabled !== false
  && !isAnonymousZenModel(model)
  && (model.status === undefined || model.status === 'active')
  && (model.capabilities?.input ?? ['text']).some((item) => String(item).startsWith('text'))
  && (model.capabilities?.output ?? ['text']).some((item) => String(item).startsWith('text'));

const pickSmallModel = (models: ModelInfo[], accept: (model: ModelInfo) => boolean) => {
  const candidates = models
    .filter((model) => model && accept(model) && isUsableTextModel(model))
    .sort((a, b) => (Number(b.time?.released) || 0) - (Number(a.time?.released) || 0));
  for (const tier of SMALL_MODEL_TIER_PRIORITY) {
    const found = candidates.find((model) => smallModelTierOf(model) === tier);
    if (found) return { providerID: found.providerID, modelID: found.id };
  }
  return null;
};

const resolveSmallModel = async ({ client, directory, model, variant, preferredProviderID, preferredModelID }: ResolutionOptions, backend: BackendDependencies): Promise<ResolvedModel | null> => {
  const models = await backend.readModelInfos(client, directory);
  const isCallable = ({ providerID, modelID }: { providerID: unknown; modelID: unknown }) => !isAnonymousZenModel(findModelInfo(models, providerID, modelID));

  const explicit = parseModelRef(isString(model) ? model : undefined);
  if (explicit && isCallable(explicit)) {
    const explicitVariant = asNonEmptyString(variant);
    if (explicitVariant) explicit.variant = explicitVariant;
    return { ...explicit, source: 'request' };
  }

  const fromSettings = readSmallModelSettingsOverride(backend.readSettings());
  if (fromSettings && isCallable(fromSettings)) return { ...fromSettings, source: 'settings' };

  const fromConfig = await getConfiguredSmallModelRef(client);
  if (fromConfig) {
    const info = findModelInfo(models, fromConfig.providerID, fromConfig.modelID);
    if (info?.enabled !== false && isCallable(fromConfig)) return { ...fromConfig, source: 'config' };
  }

  if (preferredProviderID) {
    if (preferredModelID) {
      const sessionModel = findModelInfo(models, preferredProviderID, preferredModelID) ?? { id: preferredModelID };
      if (smallModelTierOf(sessionModel) && isUsableTextModel(sessionModel)) {
        return { providerID: preferredProviderID, modelID: preferredModelID, source: 'session-model' };
      }
    }
    const small = pickSmallModelInProvider(models, preferredProviderID);
    if (small) return { ...small, source: 'session-provider-small' };
    if (preferredModelID && isCallable({ providerID: preferredProviderID, modelID: preferredModelID })) {
      return { providerID: preferredProviderID, modelID: preferredModelID, source: 'session-model' };
    }
  }

  const fallback = await getDefaultModelInfo(client);
  if (!fallback || isAnonymousZenModel(fallback)) return null;
  if (preferredProviderID && (hasProviderFields(fallback) ? fallback.providerID : undefined) !== preferredProviderID) return null;
  return { providerID: hasProviderFields(fallback) ? fallback.providerID : undefined, modelID: fallback.id, source: 'default' };
};

async function generate(options: GenerationOptions, backend: BackendDependencies) {
  const { prompt, model, variant: requestVariant, directory: rawDirectory, preferredProviderID, preferredModelID } = options;
  if (!isString(prompt) || !prompt.trim()) {
    throw Object.assign(new Error('prompt is required'), { statusCode: 400 });
  }

  const directory = isString(rawDirectory) ? rawDirectory : undefined;
  const client = backend.getClient(directory);
  if (!client) {
    throw Object.assign(new Error('No small model available — OpenCode is not reachable'), { statusCode: 404 });
  }

  const resolved = await resolveSmallModel({
    client,
    directory,
    model,
    variant: requestVariant,
    preferredProviderID,
    preferredModelID,
  }, backend);

  if (!resolved) {
    throw Object.assign(
      new Error(preferredProviderID
        ? 'No small model available within the session provider'
        : 'No small model available — OpenCode reports no default model'),
      { statusCode: 404 },
    );
  }

  const models = await backend.readModelInfos(client, directory);
  const modelInfo = findModelInfo(models, resolved.providerID, resolved.modelID);
  const variant = resolveModelVariant(modelInfo, resolved.variant);

  return generateResolvedText({ ...options, prompt }, {
    client, resolved: { ...resolved, variant }, modelInfo, directory, admitGeneration: backend.admitGeneration,
  });
}

export function generateSmallModelText(options: GenerationOptions) {
  return generate(options, defaultBackend);
}

export async function listAuthenticatedProviders(directory?: string | null) {
  const client = getSmallModelClient(directory);
  if (!client) return [];
  try {
    const [providers, models] = await Promise.all([
      listProviderInfos(client),
      listModelInfos(client, directory),
    ]);
    const enabled = new Set<string>();
    for (const model of models) {
      if (model?.enabled === false || isAnonymousZenModel(model)) continue;
      if (isString(model?.providerID) && model.providerID) enabled.add(model.providerID);
    }
    const ids = new Set<string>();
    for (const provider of providers) {
      if (isString(provider?.id) && enabled.has(provider.id)) ids.add(provider.id);
    }
    for (const id of enabled) ids.add(id);
    return Array.from(ids);
  } catch (error) {
    const refusal = getTrustRefusal(error);
    if (refusal) throw refusal;
    return [];
  }
}

const resolveReserveTokens = (outputReserveTokens: DescribeOptions['outputReserveTokens'], limits: ModelLimits) => (
  isFunction(outputReserveTokens) ? outputReserveTokens(limits) : outputReserveTokens
);

async function describe({ directory: rawDirectory, preferredProviderID, preferredModelID, outputReserveTokens, overrideModel, overrideVariant }: DescribeOptions, backend: BackendDependencies) {
  const directory = isString(rawDirectory) ? rawDirectory : undefined;
  const client = backend.getClient(directory);
  if (!client) return null;

  const resolved = await resolveSmallModel({
    client,
    directory,
    model: overrideModel,
    variant: overrideVariant,
    preferredProviderID,
    preferredModelID,
  }, backend);
  if (!resolved) return null;

  const models = await backend.readModelInfos(client, directory);
  const modelInfo = findModelInfo(models, resolved.providerID, resolved.modelID);
  const variant = resolveModelVariant(modelInfo, resolved.variant);
  const outputTokenLimit = Number(modelInfo?.limit?.output) > 0 ? Number(modelInfo?.limit?.output) : null;

  const { contextTokens, contextKnown } = getModelInputCharBudget({ modelInfo });
  const reserveTokens = resolveReserveTokens(outputReserveTokens, { contextTokens, outputTokenLimit });
  const { maxChars } = getModelInputCharBudget({ modelInfo, outputReserveTokens: reserveTokens });

  const hasLogin = modelInfo ? modelInfo.enabled !== false : true;

  return {
    ...resolved,
    variant,
    hasLogin,
    localEndpoint: isLocalModelEndpoint(modelInfo),
    inputCharBudget: maxChars,
    contextTokens,
    contextKnown,
    outputTokens: Number(reserveTokens) > 0 ? Number(reserveTokens) : null,
    structuredOutput: null,
    outputTokenLimit,
  };
}

export function describeSmallModel(options: DescribeOptions = {}) {
  return describe(options, defaultBackend);
}

export function createSmallModelBackend({ client, directory, readSettings, readModelInfos, admitGeneration }: {
  readonly client: SmallModelClient;
  readonly directory: string;
  readonly readSettings: () => SmallModelSettings;
  readonly readModelInfos: () => Promise<ModelInfo[]>;
  readonly admitGeneration: SmallModelGenerationAdmission;
}) {
  const backend: BackendDependencies = {
    getClient: () => client, readSettings, readModelInfos, admitGeneration,
  };
  return {
    generateSmallModelText: (options: GenerationOptions) => generate({ ...options, directory }, backend),
    describeSmallModel: (options: DescribeOptions = {}) => describe({ ...options, directory }, backend),
  };
}
