import path from 'node:path';
import { nativeArtifactFixture } from './native-artifacts.test-support.js';
import { assertNativeArtifactPayload, captureNativeArtifact, nativeArtifactManifestSchema, nativeArtifactRenderSchema } from './native-artifacts-contract.js';
import { createArtifactSnapshotStore } from './artifacts-store.js';
import { BotArtifactError } from './artifacts-contract.js';
import {
  collectNativeArtifact, createNativeArtifactService, createNativeArtifactTransport, nativeArtifactCaptureScope,
} from './native-artifacts-transport.js';

export async function nativeTransportFixture() {
  const f = await nativeArtifactFixture();
  const render = nativeArtifactRenderSchema.parse({ ...f.render,
    body: { format: 'html', content: `<p>${'\u00e9'.repeat(150_000)}</p>` } });
  await f.record(render);
  const captured = captureNativeArtifact(render);
  const captureDirectory = path.join(f.root, 'durable-captures');
  const openCapture = () => createArtifactSnapshotStore({
    directory: captureDirectory, manifestSchema: nativeArtifactManifestSchema, assertPayload: assertNativeArtifactPayload,
  });
  const capture = openCapture();
  const scope = { binding: render.binding, origin: render.origin };
  await capture.write(nativeArtifactCaptureScope(scope), captured.manifest, captured.bytes);
  const authentication = { allowed: true };
  const rebuildService = () => createNativeArtifactService({
    scope, capture: openCapture(), admission: f.admission,
    assertAuthenticated: async () => {
      if (!authentication.allowed) throw new BotArtifactError('AUTHENTICATION_REQUIRED', 401);
    },
  });
  const service = rebuildService();
  const responseSizes: number[] = [];
  const transport = createNativeArtifactTransport({ request: async (operation, body, signal) => {
    const reply = await service.request(operation, body, signal);
    responseSizes.push(Buffer.byteLength(JSON.stringify(reply)));
    return reply;
  } });
  const collect = (overrides: Partial<Parameters<typeof collectNativeArtifact>[0]> = {}) =>
    collectNativeArtifact({ scope, transport, admission: f.admission, artifacts: f.owner, ...overrides });
  return { ...f, render, captured, captureDirectory, scope, authentication, service, rebuildService, responseSizes, transport, collect };
}
