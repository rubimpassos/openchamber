import { artifactIdFor, BotArtifactError } from './artifacts-contract.js';
import type { createNativeArtifactOriginAuthority } from './native-artifacts-authority.js';
import { assertNativeArtifactSource } from './native-artifacts-contract.js';
import type { NativeArtifactManifest } from './native-artifacts-contract.js';
import { collectNativeArtifact } from './native-artifacts-transport.js';
import type { createNativeArtifactTransport, NativeArtifactTransportScope } from './native-artifacts-transport.js';
import { assertNativeArtifactCurrent, createNativeArtifacts, withNativeArtifactCurrent } from './native-artifacts.js';

type Options = {
  readonly dataDir: string;
  readonly authority: Pick<ReturnType<typeof createNativeArtifactOriginAuthority>, 'admission' | 'readOrigins'>;
  readonly transportFor: (scope: NativeArtifactTransportScope) => Promise<ReturnType<typeof createNativeArtifactTransport>>;
};
type Collection = { readonly spaceId: string; readonly artifactId?: string };
type Attached = NativeArtifactManifest['metadata'] & { readonly publication: 'attached' };

export function createNativeArtifactCollection({ dataDir, authority, transportFor }: Options) {
  const artifacts = createNativeArtifacts({ dataDir, admission: authority.admission });
  const pending = new Set<Promise<readonly Attached[]>>();
  const run = async ({ spaceId, artifactId }: Collection): Promise<readonly Attached[]> => {
    const origins = await authority.readOrigins(spaceId);
    const attached: Attached[] = [];
    const failures: unknown[] = [];
    for (const origin of origins) {
      const id = artifactIdFor(origin);
      if (artifactId !== undefined && artifactId !== id) continue;
      try {
        const verified = await authority.admission.readVerifiedRender(origin);
        try {
          const retained = await artifacts.read(origin.sessionId, id);
          assertNativeArtifactSource(retained.manifest, verified, origin);
          await withNativeArtifactCurrent(authority.admission, origin.sessionId, async (current) => {
            assertNativeArtifactCurrent(retained.manifest.binding, retained.manifest.metadata.requirement, current);
            attached.push({ ...retained.manifest.metadata, publication: 'attached' });
          });
          continue;
        } catch (error) {
          if (!(error instanceof BotArtifactError) || error.code !== 'BOT_ARTIFACT_NOT_FOUND') throw error;
        }
        const scope = { binding: verified.binding, origin };
        const transport = await transportFor(scope);
        attached.push(await collectNativeArtifact({ scope, transport, admission: authority.admission, artifacts }));
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Native artifact collection is incomplete');
    return attached;
  };
  return {
    artifacts,
    collect(request: Collection) {
      const operation = run(request);
      pending.add(operation);
      void operation.then(() => pending.delete(operation), () => pending.delete(operation));
      return operation;
    },
    async flush() {
      const settled = await Promise.allSettled([...pending]);
      const failures = settled.filter((result) => result.status === 'rejected').map((result) => result.reason);
      if (failures.length) throw new AggregateError(failures, 'Native artifact shutdown could not fully drain');
    },
  };
}
