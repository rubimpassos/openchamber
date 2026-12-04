import type {
  ExperimentalGenerateTextInput,
  ExperimentalSessionImportInput,
  JsonValue,
  OpenCode,
  OpenCodeClient,
} from '@opencode/client/promise';

export interface GenerationOptions {
  prompt: unknown;
  system?: unknown;
  maxOutputTokens?: unknown;
  model?: unknown;
  variant?: unknown;
  directory?: unknown;
  preferredProviderID?: unknown;
  preferredModelID?: unknown;
  responseSchema?: JsonValue | undefined;
  timeoutMs?: unknown;
  signal?: AbortSignal | undefined;
  onOverflow?: 'truncate' | 'error';
  sessionID?: string | undefined;
  readonly cache?: TextGenerationCache | null;
}

export interface ResolvedModel {
  readonly providerID: unknown;
  readonly modelID: unknown;
  readonly variant?: string | undefined;
  readonly source: 'request' | 'settings' | 'config' | 'session-model' | 'session-provider-small' | 'default';
}

export interface ModelLimits {
  contextTokens: number;
  outputTokenLimit: number | null;
}

export interface DescribeOptions {
  directory?: unknown;
  preferredProviderID?: unknown;
  preferredModelID?: unknown;
  outputReserveTokens?: number | ((limits: ModelLimits) => number) | undefined;
  overrideModel?: unknown;
  overrideVariant?: unknown;
}

export interface GeneratedTextResult {
  text: string;
  providerID: unknown;
  modelID: unknown;
  source: ResolvedModel['source'];
  inputTruncated?: true;
  readonly cached?: true;
}

export interface SmallModelSettings {
  readonly smallModelUseDefault?: unknown;
  readonly smallModelOverride?: unknown;
  readonly smallModelVariant?: unknown;
}

export interface SmallModelGenerationAttempt extends ResolvedModel {
  readonly directory: string | undefined;
  readonly sessionID: string | undefined;
  readonly prompt: string;
  readonly signal: AbortSignal;
  readonly attempt: number;
  readonly catalogAttempt: number;
  readonly structuredOutputAttempt: 0 | 1;
}

export type SmallModelGenerationDispatchOutcome =
  | { readonly kind: 'returned'; readonly text: string }
  | { readonly kind: 'known-unsent'; readonly cause: unknown }
  | { readonly kind: 'uncertain'; readonly cause: unknown };

export type SmallModelGenerationAdmission = (attempt: SmallModelGenerationAttempt) =>
  Promise<{
    readonly kind: 'admitted';
    readonly dispatch?: (submit: () => Promise<SmallModelGenerationDispatchOutcome>) => Promise<SmallModelGenerationDispatchOutcome>;
  } | { readonly kind: 'refused' }>;

export interface TextGenerationCache {
  get(key: TextGenerationCacheKey): Promise<{ readonly buffer: Buffer } | null>;
  set(key: TextGenerationCacheKey, buffer: Buffer): Promise<void>;
}

export interface TextGenerationCacheKey {
  readonly providerID: unknown;
  readonly modelID: unknown;
  readonly variant?: string;
  readonly prompt: string;
}

type GenerateAPI = OpenCodeClient['experimental']['generate'];
type SessionAPI = OpenCodeClient['experimental']['session'];

type ForwardedSessionImportInput = Omit<ExperimentalSessionImportInput, 'info' | 'messages'> & {
  readonly info: object;
  readonly messages: unknown;
};

export type ForwardedGenerationInput = Omit<ExperimentalGenerateTextInput, 'model'> & {
  model?: {
    id: unknown;
    providerID: unknown;
    variant?: string;
  } | null | undefined;
};

export type SmallModelClient = Omit<OpenCodeClient, 'experimental'> & {
  experimental: Omit<OpenCodeClient['experimental'], 'generate' | 'session'> & {
    session: Omit<SessionAPI, 'import'> & {
      import: (input: ForwardedSessionImportInput, options?: OpenCode.RequestOptions) => ReturnType<SessionAPI['import']>;
    };
    generate: Omit<GenerateAPI, 'text'> & {
      text: (
        input: ForwardedGenerationInput,
        options?: OpenCode.RequestOptions,
      ) => ReturnType<GenerateAPI['text']>;
    };
  };
};
