import { setTimeout as delay } from 'node:timers/promises';
import type { JsonValue, ModelInfo } from '@opencode/client';
import type {
  ForwardedGenerationInput, GeneratedTextResult, GenerationOptions, ResolvedModel,
  SmallModelClient, SmallModelGenerationAdmission, SmallModelGenerationAttempt, SmallModelGenerationDispatchOutcome,
} from './contracts.js';
import { getTrustRefusal } from './client.js';

const DEFAULT_TIMEOUT_MS = 60_000;
const TIMEOUT_PER_TOKEN_MS = 40;
const TIMEOUT_MAX_MS = 900_000;
const DEFAULT_CONTEXT_TOKENS = 64_000;
const OUTPUT_RESERVE_TOKENS = 4_000;
const UNAVAILABLE_RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000, 16_000];
let unavailableRetryDelaysMs = UNAVAILABLE_RETRY_DELAYS_MS;

const isString = (value: unknown): value is string => typeof value === 'string';
const hasCatalogErrorFields = (value: unknown): value is {
  _tag?: unknown; providerID?: unknown; modelID?: unknown; service?: unknown;
} => value !== null && value !== undefined;

export class SmallModelAdmissionRefusedError extends Error {
  override readonly name = 'SmallModelAdmissionRefusedError';
  readonly attempt: SmallModelGenerationAttempt;
  constructor(attempt: SmallModelGenerationAttempt, options?: ErrorOptions) {
    super('Small-model generation was refused by its application owner', options);
    this.attempt = attempt;
  }
}

export const generationBudgetMs = (promptChars: number) => Math.min(
  TIMEOUT_MAX_MS,
  DEFAULT_TIMEOUT_MS + Math.max(0, Math.ceil(Number(promptChars) / 4)) * TIMEOUT_PER_TOKEN_MS,
);

export const setUnavailableRetryDelaysForTest = (delays = UNAVAILABLE_RETRY_DELAYS_MS) => {
  unavailableRetryDelaysMs = delays;
};

const isCatalogNotReady = (cause: unknown, model: ResolvedModel) => hasCatalogErrorFields(cause) && (
  (cause?._tag === 'ModelNotFoundError'
    && cause.providerID === model.providerID && cause.modelID === model.modelID)
  || (cause?._tag === 'ServiceUnavailableError' && cause.service === 'plugin')
);

export const getModelInputCharBudget = ({ modelInfo, outputReserveTokens }: {
  modelInfo: ModelInfo | null;
  outputReserveTokens?: number | undefined;
}) => {
  const context = Number(modelInfo?.limit?.context);
  const known = context > 0;
  const contextTokens = known ? context : DEFAULT_CONTEXT_TOKENS;
  const reserve = Number(outputReserveTokens) > 0 ? Number(outputReserveTokens) : OUTPUT_RESERVE_TOKENS;
  const inputBudgetTokens = Math.max(1_000, contextTokens - reserve);
  return { maxChars: inputBudgetTokens * 4, contextTokens, contextKnown: known };
};

const resolveOutputTokens = ({ modelInfo, maxOutputTokens }: {
  modelInfo: ModelInfo | null; maxOutputTokens: unknown;
}) => {
  const requested = Number(maxOutputTokens) > 0 ? Number(maxOutputTokens) : 0;
  if (!requested) return undefined;
  const limit = Number(modelInfo?.limit?.output);
  return limit > 0 ? Math.min(requested, limit) : requested;
};

const clampPromptToModelLimit = ({ prompt, modelInfo, providerID, modelID, onOverflow, outputReserveTokens }: {
  prompt: string; modelInfo: ModelInfo | null; providerID: unknown; modelID: unknown;
  onOverflow: GenerationOptions['onOverflow']; outputReserveTokens: number | undefined;
}) => {
  const { maxChars } = getModelInputCharBudget({ modelInfo, outputReserveTokens });
  if (prompt.length <= maxChars) return { prompt, truncated: false };
  if (onOverflow === 'error') {
    throw Object.assign(
      new Error(`Input is too large for ${providerID}/${modelID}: ${prompt.length} characters exceeds the ${maxChars} the model's context allows`),
      { statusCode: 413, code: 'context-too-small', providerID, modelID, requiredChars: prompt.length, availableChars: maxChars },
    );
  }
  return { prompt: `${prompt.slice(0, maxChars)}…`, truncated: true };
};

const JSON_FENCE = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/;
const buildSchemaInstruction = (responseSchema: JsonValue) =>
  `Reply with JSON matching this schema and nothing else: ${JSON.stringify(responseSchema)}`;
const extractJsonText = (raw: string) => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const fenced = JSON_FENCE.exec(trimmed);
  const candidate = (fenced ? fenced[1] ?? '' : trimmed).trim();
  try {
    JSON.parse(candidate);
    return candidate;
  } catch {
    return null;
  }
};

const requestOptions = ({ timeoutMs, promptChars, signal }: {
  timeoutMs: unknown; promptChars: number; signal: AbortSignal | undefined;
}) => {
  const budgetMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : generationBudgetMs(promptChars);
  const deadline = AbortSignal.timeout(budgetMs);
  return { budgetMs, deadline, signal: signal ? AbortSignal.any([deadline, signal]) : deadline };
};

interface GenerationExecution {
  readonly client: SmallModelClient;
  readonly resolved: ResolvedModel;
  readonly modelInfo: ModelInfo | null;
  readonly directory: string | undefined;
  readonly admitGeneration: SmallModelGenerationAdmission | undefined;
}

export async function generateResolvedText(
  { prompt, system, maxOutputTokens, responseSchema, timeoutMs, signal, onOverflow = 'truncate', cache = null, sessionID }: GenerationOptions & { readonly prompt: string },
  { client, resolved, modelInfo, directory, admitGeneration }: GenerationExecution,
) {
  const { variant } = resolved;
  const outputTokens = resolveOutputTokens({ modelInfo, maxOutputTokens });
  const clamped = clampPromptToModelLimit({
    prompt: prompt.trim(), modelInfo, providerID: resolved.providerID, modelID: resolved.modelID,
    onOverflow, outputReserveTokens: outputTokens,
  });
  const sections = [];
  if (isString(system) && system.trim()) sections.push(system.trim());
  sections.push(clamped.prompt);
  if (responseSchema) sections.push(buildSchemaInstruction(responseSchema));
  const fullPrompt = sections.join('\n\n');
  const generationOptions = requestOptions({ timeoutMs, promptChars: fullPrompt.length, signal });
  const unavailableMessage = `Model unavailable: ${resolved.providerID}/${resolved.modelID}`;
  const deadlineError = (cause: unknown) => Object.assign(
    new Error(`${resolved.providerID}/${resolved.modelID} did not finish within the ${Math.round(generationOptions.budgetMs / 1000)}s budget for this prompt size`, { cause }),
    { statusCode: 504, code: 'generation-timeout', providerID: resolved.providerID, modelID: resolved.modelID },
  );
  let attempt = 0;
  const sendWithCatalogRetry = async (structuredOutputAttempt: 0 | 1) => {
    for (let catalogAttempt = 0; ; catalogAttempt += 1) {
      const model: NonNullable<ForwardedGenerationInput['model']> = { id: resolved.modelID, providerID: resolved.providerID };
      if (variant) model.variant = variant;
      let dispatch: Extract<Awaited<ReturnType<SmallModelGenerationAdmission>>, { kind: 'admitted' }>['dispatch'] = undefined;
      if (admitGeneration) {
        const context: SmallModelGenerationAttempt = {
          ...resolved, directory, sessionID, prompt: fullPrompt, signal: generationOptions.signal,
          attempt, catalogAttempt, structuredOutputAttempt,
        };
        const admission = await admitGeneration(context);
        switch (admission.kind) {
          case 'refused': throw new SmallModelAdmissionRefusedError(context);
          case 'admitted': dispatch = admission.dispatch; break;
          default: {
            const unreachable: never = admission;
            throw unreachable;
          }
        }
      }
      attempt += 1;
      const submit = async (): Promise<SmallModelGenerationDispatchOutcome> => {
        if (admitGeneration && generationOptions.signal.aborted) {
          return { kind: 'known-unsent', cause: generationOptions.signal.reason };
        }
        try {
          const result = await client.experimental.generate.text({ prompt: fullPrompt, model }, generationOptions);
          return { kind: 'returned', text: isString(result?.text) ? result.text : '' };
        } catch (cause) {
          return { kind: 'uncertain', cause };
        }
      };
      const result = dispatch ? await dispatch(submit) : await submit();
      switch (result.kind) {
        case 'returned': return result.text;
        case 'known-unsent':
        case 'uncertain': break;
        default: return result satisfies never;
      }
      const error = result.cause;
      if (generationOptions.deadline.aborted) throw deadlineError(error);
      const refusal = getTrustRefusal(error);
      if (refusal) throw refusal;
      if (!isCatalogNotReady(error, resolved)) throw error;
      if (catalogAttempt < unavailableRetryDelaysMs.length) {
        await delay(unavailableRetryDelaysMs[catalogAttempt], undefined, { signal: generationOptions.signal })
          .catch((delayError) => {
            throw generationOptions.deadline.aborted ? deadlineError(delayError) : delayError;
          });
        continue;
      }
      throw Object.assign(new Error(unavailableMessage), { statusCode: 503, code: 'small-model-unavailable' });
    }
  };
  let cacheKey: Parameters<NonNullable<GenerationOptions['cache']>['get']>[0] | null = cache && !responseSchema
    ? { providerID: resolved.providerID, modelID: resolved.modelID, prompt: fullPrompt } : null;
  if (cacheKey && variant) cacheKey = { ...cacheKey, variant };
  const cached = cacheKey ? await cache?.get(cacheKey) : null;
  if (cached) {
    return {
      text: cached.buffer.toString('utf8'), providerID: resolved.providerID, modelID: resolved.modelID,
      source: resolved.source, cached: true as const,
    };
  }
  let text = await sendWithCatalogRetry(0);
  if (responseSchema) {
    let json = extractJsonText(text);
    if (json === null) {
      text = await sendWithCatalogRetry(1);
      json = extractJsonText(text);
    }
    if (json === null) {
      throw Object.assign(
        new Error(`${resolved.providerID}/${resolved.modelID} did not return JSON matching the requested schema`),
        { statusCode: 422, code: 'structured-output-unsupported', providerID: resolved.providerID, modelID: resolved.modelID },
      );
    }
    text = json;
  }
  if (cacheKey && text.trim()) await cache?.set(cacheKey, Buffer.from(text.trim(), 'utf8'));
  const result: GeneratedTextResult = {
    text: text.trim(), providerID: resolved.providerID, modelID: resolved.modelID, source: resolved.source,
  };
  if (clamped.truncated) result.inputTruncated = true;
  return result;
}
