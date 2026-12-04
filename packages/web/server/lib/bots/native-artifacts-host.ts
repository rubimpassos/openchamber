import { AsyncLocalStorage } from 'node:async_hooks';
import { BotArtifactError } from './artifacts-contract.js';
import type { createNativeArtifactOriginAuthority } from './native-artifacts-authority.js';
import { createNativeArtifactCollection } from './native-artifacts-collection.js';
import { createNativeArtifactSpaceTransport } from './native-artifacts-space.js';
import { createNativeArtifactRead } from './native-artifacts.js';
import type { IsolatedSpacesHost } from './isolated-stages.types.js';
import type { createBotWorkSessions } from './work-sessions.js';

type Options = {
  readonly dataDir: string;
  readonly work: Pick<ReturnType<typeof createBotWorkSessions>, 'read' | 'list'>;
  readonly authorityFor: (sessionId: string) => ReturnType<typeof createNativeArtifactOriginAuthority>;
  readonly getSpacesHost: () => IsolatedSpacesHost | null;
  readonly assertStarted: () => void;
};
type Wake = { readonly sessionId: string; readonly spaceId: string; readonly artifactId: string };

export function createNativeArtifactHost(options: Options) {
  const reading = new AsyncLocalStorage<boolean>();
  const pending = new Set<Promise<void>>();
  const track = (operation: Promise<void>) => {
    pending.add(operation);
    void operation.then(() => pending.delete(operation), () => pending.delete(operation));
    return operation;
  };
  const ownerFor = (sessionId: string) => {
    const authority = options.authorityFor(sessionId);
    return createNativeArtifactCollection({
      dataDir: options.dataDir, authority,
      transportFor: async (scope) => {
        const host = options.getSpacesHost();
        if (!host) throw new BotArtifactError('BOT_ISOLATION_UNAVAILABLE', 503);
        return createNativeArtifactSpaceTransport({ host, scope, admission: authority.admission });
      },
    });
  };
  const collect = async (sessionId: string, request: { readonly spaceId: string; readonly artifactId?: string }) => {
    const work = await options.work.read(sessionId);
    if (!work || work.role !== 'work' || work.sessionId !== sessionId || work.space?.rootSessionId !== sessionId
      || work.space.spaceId !== request.spaceId) return;
    await ownerFor(sessionId).collect(request);
  };
  return {
    assertWorkStarted() {
      if (!reading.getStore()) options.assertStarted();
    },
    collect({ sessionId, spaceId, artifactId }: Wake) {
      options.assertStarted();
      return track(reading.run(true, () => collect(sessionId, { spaceId, artifactId })));
    },
    recover(spaceId?: string) {
      options.assertStarted();
      return track(reading.run(true, async () => {
        const failures: unknown[] = [];
        for (const work of await options.work.list()) {
          if (work.role !== 'work' || work.space?.rootSessionId !== work.sessionId
            || spaceId !== undefined && work.space.spaceId !== spaceId) continue;
          try { await collect(work.sessionId, { spaceId: work.space.spaceId }); }
          catch (error) { failures.push(error); }
        }
        if (failures.length) throw new AggregateError(failures, 'Native artifact host recovery is incomplete');
      }));
    },
    read: (sessionId: string, id: string) => createNativeArtifactRead({
      dataDir: options.dataDir, admission: options.authorityFor(sessionId).readAdmission,
    })(sessionId, id),
    async flush() {
      const settled = await Promise.allSettled([...pending]);
      const failures = settled.filter((result) => result.status === 'rejected').map((result) => result.reason);
      if (failures.length) throw new AggregateError(failures, 'Native artifact host shutdown could not fully drain');
    },
  };
}
