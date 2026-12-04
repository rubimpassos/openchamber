import path from 'node:path';
import { BotArtifactError } from './artifacts-contract.js';
import { createArtifactSnapshotStore } from './artifacts-store.js';
import type { createBotArtifactStore } from './artifacts-store.js';
import type { BotDefinition } from './config.js';
import type { NativeWorkJudgmentArtifact } from './native-work-judgment.js';
import {
  assertNativeArtifactPayload, assertNativeArtifactSource, nativeArtifactBindingSchema, nativeArtifactManifestSchema,
  nativeArtifactOriginSchema, nativeArtifactRenderSchema,
} from './native-artifacts-contract.js';
import type { NativeArtifactBinding, NativeArtifactOrigin, NativeArtifactRender, NativeArtifactSnapshot } from './native-artifacts-contract.js';

export type NativeArtifactCurrent = {
  readonly binding: NativeArtifactBinding;
  readonly bot: Pick<BotDefinition, 'id' | 'enabled' | 'projects' | 'artifacts'>;
};
export type NativeArtifactAdmission = {
  readonly withCurrent: <Result>(sessionId: string, operation: (current: NativeArtifactCurrent) => Promise<Result>) => Promise<Result>;
  readonly readVerifiedRender: (origin: NativeArtifactOrigin) => Promise<NativeArtifactRender>;
};
type Options = {
  readonly dataDir: string; readonly admission: NativeArtifactAdmission;
  readonly fsImpl?: Parameters<typeof createBotArtifactStore>[0]['fsImpl'];
};
type ReadOptions = Omit<Options, 'admission'> & { readonly admission: Pick<NativeArtifactAdmission, 'withCurrent'> };
const scopeFor = ({ projectId, botId, sessionId }: NativeArtifactBinding) => ['native-work', projectId, botId, sessionId];
const storeFor = ({ dataDir, fsImpl }: Omit<Options, 'admission'>) => {
  const options = {
    directory: path.join(dataDir, 'bots', 'artifacts'),
    manifestSchema: nativeArtifactManifestSchema, assertPayload: assertNativeArtifactPayload,
  };
  return createArtifactSnapshotStore(fsImpl ? { ...options, fsImpl } : options);
};

export function withNativeArtifactCurrent<Result>(admission: Pick<NativeArtifactAdmission, 'withCurrent'>, sessionId: string,
  operation: (current: NativeArtifactCurrent) => Promise<Result>) {
  return admission.withCurrent(sessionId, async (current) => {
    const { bot } = current;
    const binding = nativeArtifactBindingSchema.parse(current.binding);
    if (binding.sessionId !== sessionId || bot.id !== binding.botId) throw new BotArtifactError('BOT_ARTIFACT_BINDING_MISMATCH', 403);
    if (!bot.enabled || !Object.hasOwn(bot.projects, binding.projectId)) throw new BotArtifactError('BOT_PROJECT_ACCESS_REQUIRED', 403);
    return operation({ bot, binding });
  });
}

export function assertNativeArtifactCurrent(binding: NativeArtifactBinding, requirement: string, current: NativeArtifactCurrent) {
  if (JSON.stringify(current.binding) !== JSON.stringify(binding)) throw new BotArtifactError('BOT_NATIVE_ARTIFACT_SCOPE_CHANGED', 409);
  if (!current.bot.artifacts.some((required) => required.id === requirement)) {
    throw new BotArtifactError('BOT_ARTIFACT_REQUIREMENT_INVALID', 400);
  }
}

export function createNativeArtifactRead({ admission, ...options }: ReadOptions) {
  const store = storeFor(options);
  return (sessionId: string, id: string) => withNativeArtifactCurrent(admission, sessionId, async ({ binding }) => {
    const manifest = await store.manifest(scopeFor(binding), id);
    if (JSON.stringify(scopeFor(manifest.binding)) !== JSON.stringify(scopeFor(binding))
      || manifest.binding.directory !== binding.directory || manifest.binding.spaceId !== binding.spaceId
      || JSON.stringify(manifest.binding.source) !== JSON.stringify(binding.source)) {
      throw new BotArtifactError('BOT_ARTIFACT_BINDING_MISMATCH', 403);
    }
    const { payload, bytes } = await store.payload(manifest);
    return { manifest, payload, bytes };
  });
}

export function createNativeArtifacts({ dataDir, admission, fsImpl }: Options) {
  const store = storeFor({ dataDir, fsImpl });
  return {
    async attach(origin: NativeArtifactOrigin, captured: NativeArtifactSnapshot) {
      const authenticated = nativeArtifactOriginSchema.parse(origin);
      const manifest = nativeArtifactManifestSchema.parse(captured.manifest);
      const bytes = Buffer.from(captured.bytes);
      assertNativeArtifactPayload(manifest, bytes);
      if (JSON.stringify(manifest.metadata.source) !== JSON.stringify(authenticated)) {
        throw new BotArtifactError('BOT_ARTIFACT_BINDING_MISMATCH', 403);
      }
      const verified = nativeArtifactRenderSchema.parse(await admission.readVerifiedRender(authenticated));
      assertNativeArtifactSource(manifest, verified, authenticated);
      return withNativeArtifactCurrent(admission, authenticated.sessionId, async (current) => {
        assertNativeArtifactCurrent(manifest.binding, manifest.metadata.requirement, current);
        const saved = await store.write(scopeFor(current.binding), manifest, bytes);
        return { ...saved.metadata, publication: 'attached' as const };
      });
    },
    read: createNativeArtifactRead({ dataDir, admission, fsImpl }),
    presented: (sessionId: string): Promise<readonly NativeWorkJudgmentArtifact[]> => withNativeArtifactCurrent(admission, sessionId, async ({ binding, bot }) => {
      const entries: NativeWorkJudgmentArtifact[] = [];
      for (let offset: number | null = 0; offset !== null;) {
        const page = await store.manifests(scopeFor(binding), { offset, limit: 100 });
        for (const manifest of page.entries) {
          if (JSON.stringify(scopeFor(manifest.binding)) !== JSON.stringify(scopeFor(binding))) {
            throw new BotArtifactError('BOT_ARTIFACT_BINDING_MISMATCH', 403);
          }
          if (JSON.stringify(manifest.binding) !== JSON.stringify(binding)
            || !bot.artifacts.some((required) => required.id === manifest.metadata.requirement)) continue;
          const { payload } = await store.payload(manifest);
          const { id, requirement, title, createdAt } = manifest.metadata;
          entries.push({ id, payloadDigest: manifest.payloadDigest, requirement, title, createdAt, content: payload.body.content.slice(0, 20_000) });
        }
        offset = page.nextOffset;
      }
      return entries;
    }),
  };
}
