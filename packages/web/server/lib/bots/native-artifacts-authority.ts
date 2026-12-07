import { z } from 'zod';
import { createOpenCodeClient } from '../openchamber-sessions/opencode-client.js';
import { createBotAdapterState } from './adapter-state.js';
import { artifactHash, artifactDigestSchema, artifactText, BOT_ARTIFACT_CATALOG_BYTES, BotArtifactError } from './artifacts-contract.js';
import type { BotDefinition } from './config.js';
import type { BotMainSession } from './main-sessions.js';
import {
  nativeArtifactBindingSchema, nativeArtifactInput, nativeArtifactOriginSchema, nativeArtifactRenderSchema,
} from './native-artifacts-contract.js';
import type { NativeArtifactOrigin, NativeArtifactRender } from './native-artifacts-contract.js';
import { createNativeArtifactRenderReader } from './native-artifacts-source.js';
import type { NativeArtifactAdmission, NativeArtifactCurrent } from './native-artifacts.js';
import { assertNativeArtifactCurrent } from './native-artifacts.js';
import type { createBotWorkSessions } from './work-sessions.js';
import type { BotWorkSessionBinding } from './work-sessions.js';
import type { createBotWorkSpacePlacement } from './work-space-placement.js';
import type { BotWorkSpaceBinding } from './work-space-placement.js';

type Options = {
  readonly dataDir: string;
  readonly sessionId: string;
  readonly work: Pick<ReturnType<typeof createBotWorkSessions>, 'withArtifactReadAdmission'>;
  readonly placement: Pick<ReturnType<typeof createBotWorkSpacePlacement>, 'reuse'>;
  readonly readBot: (botId: string) => Promise<BotDefinition>;
  readonly admitMainSession?: (sessionId: string) => Promise<BotMainSession | null>;
};
const originRecordSchema = z.object({
  render: nativeArtifactRenderSchema,
  inputDigest: artifactDigestSchema,
  sourceDigest: artifactDigestSchema,
}).strict().refine(({ render, inputDigest, sourceDigest }) => inputDigest === nativeArtifactInput(render).inputDigest
  && sourceDigest === artifactHash(JSON.stringify(render)));
const catalogSchema = z.object({
  version: z.literal(1), binding: nativeArtifactBindingSchema,
  origins: z.array(originRecordSchema).max(4096),
}).strict().refine((catalog) => {
  const origins = catalog.origins.map(({ render }) => JSON.stringify(render.origin));
  return new Set(origins).size === origins.length
    && catalog.origins.every(({ render }) => JSON.stringify(render.binding) === JSON.stringify(catalog.binding))
    && Buffer.byteLength(JSON.stringify(catalog)) <= BOT_ARTIFACT_CATALOG_BYTES;
}, 'Native artifact origin catalog is full or inconsistent');
type Catalog = z.output<typeof catalogSchema>;

export function createNativeArtifactOriginAuthority(options: Options) {
  const sessionId = artifactText.parse(options.sessionId);
  const key = { sessionId };
  const records = createBotAdapterState({ dataDir: options.dataDir, name: 'native-artifact-origins', schema: catalogSchema });
  const assertOrigin = (raw: NativeArtifactOrigin) => {
    const origin = nativeArtifactOriginSchema.parse(raw);
    if (origin.sessionId !== sessionId) throw new BotArtifactError('BOT_ARTIFACT_BINDING_MISMATCH', 403);
    return origin;
  };
  type Operation<Result> = (current: NativeArtifactCurrent, catalog: Catalog | null) => Promise<Result>;
  const withBinding = async <Result>({ work, placement, bot }: {
    readonly work: BotWorkSessionBinding;
    readonly placement: BotWorkSpaceBinding;
    readonly bot: BotDefinition;
  }, operation: Operation<Result>) => {
    if (work.role !== 'work' || work.sessionId !== sessionId || !work.space
      || placement.state !== 'ready' || placement.source.kind !== 'native-bot-checkout' || !placement.sourceDirectory) {
      throw new BotArtifactError('BOT_NATIVE_ARTIFACT_SCOPE_UNAVAILABLE', 409);
    }
    if (bot.id !== work.botId || !bot.enabled || !Object.hasOwn(bot.projects, work.projectId)) {
      throw new BotArtifactError('BOT_PROJECT_ACCESS_REQUIRED', 403);
    }
    const producingScope = artifactHash(JSON.stringify({
      owner: placement.main ? 'split-native-work' : 'native-work-correction', sessionId, botId: work.botId, projectId: work.projectId,
      mainSessionId: work.mainSessionId, parentSessionId: work.parentSessionId,
      spaceRoot: work.space.rootSessionId, directory: work.directory, spaceId: work.space.spaceId,
      source: placement.source, sourceDirectory: placement.sourceDirectory, providerID: placement.providerID,
      ...(placement.main ? { main: placement.main } : {}),
    }));
    const binding = nativeArtifactBindingSchema.parse({
      kind: 'native-work', projectId: work.projectId, botId: work.botId, sessionId,
      directory: work.directory, spaceId: work.space.spaceId, source: placement.source, producingScope,
    });
    const catalog = await records.read(key);
    if (catalog && JSON.stringify(catalog.binding) !== JSON.stringify(binding)) {
      throw new BotArtifactError('BOT_NATIVE_ARTIFACT_SCOPE_CHANGED', 409);
    }
    return operation({ binding, bot }, catalog);
  };
  const withAuthority = <Result>(operation: Operation<Result>, authoring = false) =>
    options.work.withArtifactReadAdmission(sessionId, async ({ work, placement, assertOriginAuthor }) => {
      const bot = await options.readBot(work.botId);
      const access = bot.projects[work.projectId];
      if (access !== 'pr' && access !== 'merge') throw new BotArtifactError('BOT_PROJECT_ACCESS_REQUIRED', 403);
      if (authoring) {
        await assertOriginAuthor();
        if (placement.main) {
          const main = await options.admitMainSession?.(work.mainSessionId);
          if (!main || main.sessionId !== work.mainSessionId || main.createdAt !== placement.main.capture.session.createdAt) {
            throw new BotArtifactError('BOT_WORK_SCOPE_MISMATCH', 403);
          }
        }
      }
      return withBinding({ work, placement, bot }, operation);
    });
  const readConfirmed = async (origin: NativeArtifactOrigin): Promise<NativeArtifactRender> => withAuthority(async (current, catalog) => {
    const record = catalog?.origins.find(({ render }) => JSON.stringify(render.origin) === JSON.stringify(origin));
    if (!record) throw new BotArtifactError('BOT_NATIVE_ARTIFACT_ORIGIN_REQUIRED', 409);
    assertNativeArtifactCurrent(record.render.binding, record.render.requirement, current);
    return nativeArtifactRenderSchema.parse(record.render);
  });
  const reader = createNativeArtifactRenderReader({ resolveSource: async (requested) => {
    assertOrigin(requested);
    const capture = await withAuthority(async ({ binding }) => binding);
    const placed = await options.placement.reuse({
      rootSessionId: sessionId, botId: capture.botId, projectId: capture.projectId,
      hostDirectory: capture.source.projectDirectory,
    });
    if (placed.state !== 'ready') throw new BotArtifactError('BOT_NATIVE_ARTIFACT_SPACE_UNAVAILABLE', 503);
    if (placed.binding.capture.spaceId !== capture.spaceId || placed.binding.capture.directory !== capture.directory
      || JSON.stringify(placed.binding.source) !== JSON.stringify(capture.source)) {
      throw new BotArtifactError('BOT_ARTIFACT_BINDING_MISMATCH', 403);
    }
    await withAuthority(async (current) => {
      if (JSON.stringify(current.binding) !== JSON.stringify(capture)) throw new BotArtifactError('BOT_NATIVE_ARTIFACT_SCOPE_CHANGED', 409);
    });
    const backend = { baseUrl: 'http://space.invalid', fetchImpl: placed.fetchImpl };
    const client = createOpenCodeClient({ ...backend, directory: capture.directory });
    const session = await client.session.get({ sessionID: sessionId }, { signal: AbortSignal.timeout(15_000) });
    if (session.id !== sessionId || session.location.directory !== capture.directory || session.parentID || session.time.archived) {
      throw new BotArtifactError('BOT_ARTIFACT_BINDING_MISMATCH', 403);
    }
    return { binding: capture, backend };
  } });
  const admission: NativeArtifactAdmission = {
    withCurrent: (requested, operation) => {
      if (requested !== sessionId) return Promise.reject(new BotArtifactError('BOT_ARTIFACT_BINDING_MISMATCH', 403));
      return withAuthority(async (current) => operation(current));
    },
    readVerifiedRender: (requested) => readConfirmed(assertOrigin(requested)),
  };
  return {
    admission,
    readAdmission: {
      withCurrent: <Result>(requested: string, operation: (current: NativeArtifactCurrent) => Promise<Result>) => {
        if (requested !== sessionId) return Promise.reject(new BotArtifactError('BOT_ARTIFACT_BINDING_MISMATCH', 403));
        return options.work.withArtifactReadAdmission(sessionId, (current) => withBinding(current, operation));
      },
    },
    readOrigins: (spaceId: string): Promise<readonly NativeArtifactOrigin[]> => withAuthority(async (current, catalog) => {
      if (current.binding.spaceId !== spaceId) throw new BotArtifactError('BOT_ARTIFACT_BINDING_MISMATCH', 403);
      return (catalog?.origins ?? []).map(({ render }) => nativeArtifactOriginSchema.parse(render.origin));
    }),
    async admit(requested: NativeArtifactOrigin): Promise<NativeArtifactRender> {
      const origin = assertOrigin(requested);
      return records.own(key, async () => {
        const existing = await withAuthority(async (current, catalog) => {
          const record = catalog?.origins.find(({ render }) => JSON.stringify(render.origin) === JSON.stringify(origin));
          if (record) assertNativeArtifactCurrent(record.render.binding, record.render.requirement, current);
          return record?.render;
        }, true);
        if (existing) return nativeArtifactRenderSchema.parse(existing);
        const render = await reader(origin);
        return withAuthority(async (current, catalog) => {
          assertNativeArtifactCurrent(render.binding, render.requirement, current);
          await records.write(key, {
            version: 1, binding: current.binding,
            origins: [...(catalog?.origins ?? []), { render, inputDigest: nativeArtifactInput(render).inputDigest,
              sourceDigest: artifactHash(JSON.stringify(render)) }],
          });
          return nativeArtifactRenderSchema.parse(render);
        }, true);
      });
    },
  };
}
