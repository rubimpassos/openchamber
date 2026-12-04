import path from 'node:path';
import type { JsonValue } from '../shared/json-values.js';
import { BotArtifactError } from './artifacts-contract.js';
import { createNativeArtifactCapture } from './native-artifacts-capture.js';
import { nativeArtifactAdmissionReceiptSchema } from './native-artifacts-contract.js';
import type { NativeArtifactOrigin } from './native-artifacts-contract.js';
import { isBotWorkMetadata } from '../session-lead/bot-guidance.js';
import type { createBotArtifactExecution } from './artifacts-execution.js';
import { createNativeArtifactDataService } from './native-artifacts-transport.js';

type Options = {
  readonly dataDir: string;
  readonly readSession: Parameters<typeof createBotArtifactExecution>[0]['readSession'];
  readonly updateMetadata: Parameters<typeof createBotArtifactExecution>[0]['updateMetadata'];
  readonly requestOrigin: (origin: NativeArtifactOrigin, signal?: AbortSignal) => Promise<JsonValue>;
};

export function createNativeArtifactChildCapture(options: Options) {
  const shutdown = new AbortController();
  const pending = new Set<Promise<unknown>>();
  const track = <Value>(run: Promise<Value>) => {
    pending.add(run);
    const release = () => { pending.delete(run); };
    void run.then(release, release);
    return run;
  };
  const execution = async (sessionId: string) => {
    const session = await options.readSession(sessionId);
    const directory = session.location.directory;
    const spaceId = /^\/spaces\/([a-f0-9]{12})(?:\/|$)/.exec(directory)?.[1];
    if (session.id !== sessionId || session.parentID || session.time.archived || !isBotWorkMetadata(session.metadata)
      || !spaceId || path.posix.normalize(directory) !== directory) {
      throw new BotArtifactError('BOT_ARTIFACT_BINDING_MISMATCH', 403);
    }
    return { spaceId, directory };
  };
  const capture = createNativeArtifactCapture({
    dataDir: options.dataDir, execution,
    admission: { receipt: async (origin, signal) => {
      await execution(origin.sessionId);
      signal?.throwIfAborted();
      return nativeArtifactAdmissionReceiptSchema.parse(await options.requestOrigin(origin, signal));
    } },
    onCaptured: async (manifest) => {
      shutdown.signal.throwIfAborted();
      await options.updateMetadata(manifest.binding.sessionId, {
        openchamber: { botArtifactCaptured: manifest.metadata.id },
      });
    },
  });
  const service = createNativeArtifactDataService({ capture });
  return {
    ...capture,
    request: (operation: Parameters<typeof service.request>[0], body: string, signal: AbortSignal) =>
      track(service.request(operation, body, AbortSignal.any([signal, shutdown.signal]))),
    capture: (input: Parameters<typeof capture.capture>[0], context: Parameters<typeof capture.capture>[1]) => {
      if (input.artifactFor === undefined) return Promise.resolve(null);
      const signal = context.signal ? AbortSignal.any([context.signal, shutdown.signal]) : shutdown.signal;
      return track(capture.capture(input, { ...context, signal }));
    },
    async stop() {
      shutdown.abort(new BotArtifactError('BOT_NATIVE_ARTIFACT_CAPTURE_STOPPED', 499));
      await Promise.allSettled([...pending]);
    },
  };
}
