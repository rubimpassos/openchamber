import { z } from 'zod';
import { nativeBotCheckoutSourceSchema, transferDirectorySchema, transferProjectDirectory, transferSourceSchema } from '../spaces/transfer-bundle.js';
import { createBotAdapterState } from './adapter-state.js';
import { botSpaceFetch } from './isolated-transport.js';
import { readBotSpaceOptions } from './space-options.js';
import { BotServiceError } from './services/contracts.js';
import type { IsolatedSpacesHost } from './isolated-stages.types.js';
import type { NativeCheckoutRequest } from './production-worktree-contracts.js';
import type { BotDefinition } from './config.js';
import { botMainRequestSchema } from '../agent-server/bot-service-main-contract.js';
import { createOpenCodeClient } from '../openchamber-sessions/opencode-client.js';

const text = z.string().min(1);
const projectSourceSchema = transferSourceSchema.options[0];
const sourceSchema = z.discriminatedUnion('kind', [projectSourceSchema, nativeBotCheckoutSourceSchema]).readonly();
const captureSchema = z.object({
  spaceId: z.string().regex(/^[a-f0-9]{12}$/),
  directory: text,
}).strict().refine((capture) => capture.directory.startsWith(`/spaces/${capture.spaceId}/`)
  && !capture.directory.split('/').some((part) => part === '.' || part === '..')).readonly();
const identitySchema = z.object({
  version: z.literal(1),
  rootSessionId: text,
  botId: text,
  projectId: text,
  hostDirectory: text,
  providerID: text,
  source: sourceSchema,
  sourceDirectory: transferDirectorySchema.optional(),
  main: botMainRequestSchema.optional(),
}).strict().refine((identity) => {
  switch (identity.source.kind) {
    case 'project': return identity.source.directory === identity.hostDirectory
      && (identity.sourceDirectory === undefined || identity.sourceDirectory === identity.hostDirectory);
    case 'native-bot-checkout': return identity.source.projectDirectory === identity.hostDirectory
      && identity.source.projectId === identity.projectId && identity.source.botId === identity.botId
      && identity.source.sessionId === identity.rootSessionId
      && identity.sourceDirectory !== identity.hostDirectory;
    default: return assertNever(identity.source);
  }
});
const readySchema = identitySchema.safeExtend({ state: z.literal('ready'), capture: captureSchema })
  .refine((binding) => binding.source.kind !== 'native-bot-checkout' || binding.sourceDirectory !== undefined);
const bindingSchema = z.discriminatedUnion('state', [
  identitySchema.safeExtend({ state: z.literal('pending'), capture: captureSchema.nullable() }),
  readySchema,
  identitySchema.safeExtend({ state: z.literal('unavailable'), capture: captureSchema.nullable() }),
]).readonly();

export type BotWorkSpaceScope = {
  readonly rootSessionId: string;
  readonly botId: string;
  readonly projectId: string;
  readonly hostDirectory: string;
};
export type BotWorkSpaceRequest = BotWorkSpaceScope & {
  readonly main?: z.output<typeof botMainRequestSchema> | undefined;
  readonly assertCurrent?: (() => Promise<void>) | undefined;
  readonly name: string;
  readonly source: z.output<typeof projectSourceSchema>;
  readonly access?: BotDefinition['projects'][string] | undefined;
  readonly space: Parameters<typeof readBotSpaceOptions>[0];
  readonly selection: Parameters<typeof readBotSpaceOptions>[1];
};
export type BotWorkSpaceBinding = Readonly<z.output<typeof bindingSchema>>;
type ReadyBinding = Extract<BotWorkSpaceBinding, { state: 'ready' }>;
export type BotWorkNativeCorrectionCapture = ReadyBinding & {
  readonly source: z.output<typeof nativeBotCheckoutSourceSchema>;
  readonly sourceDirectory: string;
};
export type BotWorkSpacePlacementResult =
  | { readonly state: 'pending'; readonly binding: BotWorkSpaceBinding }
  | { readonly state: 'unavailable'; readonly binding: BotWorkSpaceBinding | null; readonly code: string }
  | { readonly state: 'ready'; readonly binding: ReadyBinding; readonly fetchImpl: ReturnType<typeof botSpaceFetch> };
export type BotWorkSpacePlacementOptions = {
  readonly dataDir: string;
  readonly getSpacesHost: () => IsolatedSpacesHost | null;
  readonly nativeCheckouts?: {
    readonly create: (request: NativeCheckoutRequest) => Promise<{ readonly directory: string }>;
    readonly resolve: (request: NativeCheckoutRequest) => Promise<{ readonly directory: string } | null>;
  } | undefined;
};

function refuse(code: string): never {
  throw new BotServiceError(code, 'The captured Bot work Space is unavailable. No host work was started.', 'needs-you', 503);
}
const unavailable = (binding: BotWorkSpaceBinding | null, code: string): BotWorkSpacePlacementResult =>
  ({ state: 'unavailable', binding, code });
const matches = (binding: BotWorkSpaceBinding, scope: BotWorkSpaceScope) =>
  binding.rootSessionId === scope.rootSessionId && binding.botId === scope.botId
  && binding.projectId === scope.projectId && binding.hostDirectory === scope.hostDirectory;

export function createBotWorkSpacePlacement({ dataDir, getSpacesHost, nativeCheckouts }: BotWorkSpacePlacementOptions) {
  const records = createBotAdapterState({ dataDir, name: 'work-space-placement', schema: bindingSchema });
  const keyFor = (rootSessionId: string) => ({ rootSessionId });
  const check = async (binding: ReadyBinding, host: IsolatedSpacesHost, verifyCheckout = true): Promise<string | null> => {
    switch (binding.source.kind) {
      case 'project': break;
      case 'native-bot-checkout': {
        if (!verifyCheckout) break;
        if (!nativeCheckouts) return 'BOT_NATIVE_CHECKOUT_UNAVAILABLE';
        const checkout = await nativeCheckouts.resolve({
          project: { id: binding.projectId, path: binding.hostDirectory },
          owner: { kind: 'native-session', botId: binding.botId, sessionId: binding.rootSessionId },
        });
        if (!checkout || checkout.directory !== binding.sourceDirectory) return 'BOT_WORK_SPACE_SCOPE_MISMATCH';
        break;
      }
      default: return assertNever(binding.source);
    }
    const space = (await host.journey.listSpaces({ access: true })).find((entry) => entry.id === binding.capture.spaceId);
    if (!space || space.projectDirectory !== binding.hostDirectory || space.directory !== binding.capture.directory
      || space.purpose !== 'general') return 'BOT_WORK_SPACE_SCOPE_MISMATCH';
    if (space.state !== 'running' || space.access !== 'granted' || space.accessFailures.length
      || space.damaged || space.damage || space.failure
      || !space.grants.some((grant) => 'provider' in grant && grant.provider === binding.providerID)) {
      return 'BOT_WORK_SPACE_UNAVAILABLE';
    }
    if ((await host.manager.verify(binding.capture.spaceId)).length) return 'BOT_WORK_SPACE_UNVERIFIED';
    return null;
  };
  const readyResult = (binding: ReadyBinding, verifyCheckout = true): BotWorkSpacePlacementResult =>
    ({ state: 'ready', binding, fetchImpl: async (input, init) => {
      const host = getSpacesHost();
      if (!host) refuse('BOT_ISOLATION_UNAVAILABLE');
      const failure = await check(binding, host, verifyCheckout);
      if (failure) refuse(failure);
      return botSpaceFetch(host, binding.capture.spaceId)(input, init);
    } });
  const inspect = async (binding: BotWorkSpaceBinding, verifyCheckout = true): Promise<BotWorkSpacePlacementResult> => {
    switch (binding.state) {
      case 'pending': return { state: 'pending', binding };
      case 'unavailable': return unavailable(binding, 'BOT_WORK_SPACE_ALLOCATION_UNAVAILABLE');
      case 'ready': {
        const host = getSpacesHost();
        if (!host) return unavailable(binding, 'BOT_ISOLATION_UNAVAILABLE');
        const code = await check(binding, host, verifyCheckout);
        if (code) return unavailable(binding, code);
        return readyResult(binding, verifyCheckout);
      }
      default: return assertNever(binding);
    }
  };
  const reuse = async (scope: BotWorkSpaceScope): Promise<BotWorkSpacePlacementResult> => {
    const binding = await records.read(keyFor(scope.rootSessionId));
    if (!binding) return unavailable(null, 'BOT_WORK_SPACE_BINDING_REQUIRED');
    if (!matches(binding, scope)) refuse('BOT_WORK_SPACE_SCOPE_MISMATCH');
    return inspect(binding);
  };
  const readNativeCorrectionCapture = async (scope: BotWorkSpaceScope): Promise<BotWorkNativeCorrectionCapture> => {
    const binding = await records.read(keyFor(scope.rootSessionId));
    if (!binding) refuse('BOT_WORK_SPACE_BINDING_REQUIRED');
    if (!matches(binding, scope) || binding.state !== 'ready' || binding.source.kind !== 'native-bot-checkout'
      || !binding.sourceDirectory) refuse('BOT_WORK_SPACE_SCOPE_MISMATCH');
    return Object.freeze({ ...binding, source: binding.source, sourceDirectory: binding.sourceDirectory });
  };
  const readSplitCapture = async (scope: BotWorkSpaceScope, nativeOnly = false) => {
    const binding = await records.read(keyFor(scope.rootSessionId));
    if (!binding || !matches(binding, scope) || !binding.main || nativeOnly && binding.source.kind !== 'native-bot-checkout'
      || binding.state === 'unavailable') refuse('BOT_WORK_SPACE_SCOPE_MISMATCH');
    return { ...binding, main: binding.main };
  };
  const readSplitNativeCapture = (scope: BotWorkSpaceScope) => readSplitCapture(scope, true);
  const results = async (scope: BotWorkSpaceScope) => inspect(await readSplitCapture(scope), false);
  const assertSplitNativeSession = async (scope: BotWorkSpaceScope) => {
    const binding = await readSplitNativeCapture(scope);
    if (binding.state !== 'ready') refuse('BOT_WORK_SPACE_BINDING_REQUIRED');
    const host = getSpacesHost();
    if (!host) refuse('BOT_ISOLATION_UNAVAILABLE');
    const failure = await check(binding, host, false);
    if (failure) refuse(failure);
    const client = createOpenCodeClient({ baseUrl: 'http://space.invalid', directory: binding.capture.directory,
      fetchImpl: botSpaceFetch(host, binding.capture.spaceId) });
    const session = z.object({
      id: text, location: z.object({ directory: text }), parentID: text.nullish(),
      time: z.object({ archived: z.number().nullish() }).optional(),
    }).parse(await client.session.get({ sessionID: scope.rootSessionId }));
    if (session.id !== scope.rootSessionId || session.location.directory !== binding.capture.directory
      || session.parentID || session.time?.archived) refuse('BOT_WORK_SPACE_SCOPE_MISMATCH');
  };
  const ensure = async (request: BotWorkSpaceRequest): Promise<BotWorkSpacePlacementResult> =>
    records.own(keyFor(request.rootSessionId), async () => {
      const key = keyFor(request.rootSessionId);
      const existing = await records.read(key);
      if (existing) {
        if (!matches(existing, request) || existing.providerID !== request.selection.providerID
          || transferProjectDirectory(existing.source) !== request.source.directory || request.source.kind !== 'project'
          || JSON.stringify(existing.main) !== JSON.stringify(request.main)) {
          refuse('BOT_WORK_SPACE_SCOPE_MISMATCH');
        }
        return inspect(existing);
      }
      const projectSource = projectSourceSchema.parse(request.source);
      if (projectSource.directory !== request.hostDirectory) refuse('BOT_WORK_SPACE_SCOPE_MISMATCH');
      const options = readBotSpaceOptions(request.space, request.selection);
      const host = getSpacesHost();
      if (!host) return unavailable(null, 'BOT_ISOLATION_UNAVAILABLE');
      let source: z.output<typeof sourceSchema> = projectSource;
      let sourceDirectory = request.hostDirectory;
      if (request.access === 'pr' || request.access === 'merge') {
        if (!nativeCheckouts) return unavailable(null, 'BOT_NATIVE_CHECKOUT_UNAVAILABLE');
        source = { kind: 'native-bot-checkout', projectDirectory: request.hostDirectory,
          projectId: request.projectId, botId: request.botId, sessionId: request.rootSessionId };
      }
      let pending: BotWorkSpaceBinding = {
        version: 1, rootSessionId: request.rootSessionId, botId: request.botId,
        projectId: request.projectId, hostDirectory: request.hostDirectory,
        source,
        providerID: request.selection.providerID, state: 'pending', capture: null,
      };
      if (request.main) pending = { ...pending, main: request.main };
      let binding = await records.write(key, pending);
      try {
        if (source.kind === 'native-bot-checkout') {
          if (!nativeCheckouts) refuse('BOT_NATIVE_CHECKOUT_UNAVAILABLE');
          const checkout = await nativeCheckouts.create({
            project: { id: request.projectId, path: request.hostDirectory },
            owner: { kind: 'native-session', botId: request.botId, sessionId: request.rootSessionId },
          });
          sourceDirectory = checkout.directory;
          binding = await records.write(key, { ...binding, sourceDirectory });
        }
        if (request.main && !request.assertCurrent) refuse('BOT_WORK_SPACE_SCOPE_MISMATCH');
        await request.assertCurrent?.();
        const created = await host.journey.createBotSpace({
          ...options, projectDirectory: binding.hostDirectory, name: request.name, start: 'clean',
        }, {
          sourceDirectory, source,
          onAllocated: async ({ id, directory }) => {
            if (binding.capture) refuse('BOT_WORK_SPACE_ALLOCATION_CHANGED');
            binding = await records.write(key, { ...binding, capture: { spaceId: id, directory } });
          },
        });
        if (!binding.capture || created.id !== binding.capture.spaceId || created.directory !== binding.capture.directory) {
          refuse('BOT_WORK_SPACE_ALLOCATION_CHANGED');
        }
        const ready = Object.freeze(readySchema.parse({ ...binding, state: 'ready' }));
        const code = await check(ready, host);
        if (code) {
          binding = await records.write(key, { ...binding, state: 'unavailable' });
          return unavailable(binding, code);
        }
        await records.write(key, ready);
        return readyResult(ready);
      } catch (error) {
        await records.write(key, { ...binding, state: 'unavailable' });
        throw error;
      }
    });
  return { ensure, reuse, results, readNativeCorrectionCapture, readSplitCapture, readSplitNativeCapture, assertSplitNativeSession };
}

function assertNever(value: never): never {
  throw new TypeError(`Unexpected Bot work Space state: ${String(value)}`);
}
