import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createNativeArtifacts } from './native-artifacts.js';
import { createArtifactSnapshotStore } from './artifacts-store.js';
import { assertNativeArtifactPayload, captureNativeArtifact, nativeArtifactManifestSchema } from './native-artifacts-contract.js';
import { collectNativeArtifact, createNativeArtifactService, createNativeArtifactTransport, nativeArtifactCaptureScope } from './native-artifacts-transport.js';
import { nativeArtifactFixture } from './native-artifacts.test-support.js';
import { nativeSourceFixture } from './native-artifacts-source.test-support.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true }))); });

async function fixture() {
  const f = await nativeArtifactFixture();
  roots.push(f.root);
  const wire = nativeSourceFixture(f.render.binding, f.render.origin);
  const admission = { ...f.admission, readVerifiedRender: wire.read };
  const artifacts = createNativeArtifacts({ dataDir: f.root, admission });
  const render = await wire.read(wire.origin);
  const snapshot = captureNativeArtifact(render);
  const capture = createArtifactSnapshotStore({ directory: path.join(f.root, 'native-source-captures'),
    manifestSchema: nativeArtifactManifestSchema, assertPayload: assertNativeArtifactPayload });
  const scope = { binding: render.binding, origin: render.origin };
  await capture.write(nativeArtifactCaptureScope(scope), snapshot.manifest, snapshot.bytes);
  const service = createNativeArtifactService({ scope, capture, admission, assertAuthenticated: async () => {} });
  const transport = createNativeArtifactTransport({ request: service.request });
  const collect = () => collectNativeArtifact({ scope, transport, admission, artifacts });
  return { wire, artifacts, render, snapshot, collect };
}

it('collects and presents durable evidence using the actual SDK running and completed native message', async () => {
  const f = await fixture();
  f.wire.complete();

  const attached = await f.collect();
  f.wire.state.status = 404;

  expect((await f.artifacts.read(f.wire.origin.sessionId, attached.id)).bytes).toEqual(f.snapshot.bytes);
  expect(await f.artifacts.presented(f.wire.origin.sessionId)).toEqual([{
    id: attached.id, payloadDigest: f.snapshot.manifest.payloadDigest, requirement: 'result',
    title: 'Calculator & result', createdAt: 100, content: f.render.body.content,
  }]);
});

it('refuses a capture whose exact native input was replaced before collection', async () => {
  const f = await fixture();
  f.wire.setTool({ ...f.wire.initialTool, state: { status: 'running', metadata: {},
    input: { parameters: { html: '<p>Revised result</p>', artifactFor: 'result' } } } });

  await expect(f.collect()).rejects.toMatchObject({ code: 'BOT_NATIVE_ARTIFACT_SOURCE_MISMATCH' });

  expect(await f.artifacts.presented(f.wire.origin.sessionId)).toEqual([]);
});

it('keeps an unavailable native source distinct from an empty retained artifact projection', async () => {
  const f = await fixture();
  f.wire.state.status = 404;

  await expect(f.collect()).rejects.toThrow();

  expect(await f.artifacts.presented(f.wire.origin.sessionId)).toEqual([]);
});
