import fs from 'node:fs/promises';
import { afterEach, expect, it } from 'vitest';
import { z } from 'zod';
import { createNativeArtifacts } from './native-artifacts.js';
import { nativeArtifactManifestSchema } from './native-artifacts-contract.js';
import { nativeArtifactCaptureScope } from './native-artifacts-transport.js';
import { artifactIdFor } from './artifacts-contract.js';
import { nativeCaptureFixture } from './native-artifacts-capture.test-support.js';
import type { RenderFormat } from './native-artifacts-capture.test-support.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true }))); });

it.each(['html', 'ui'] as const)('retains managed %s evidence through SDK source, durable capture, a live answer and verified collection', async (format: RenderFormat) => {
  const f = await nativeCaptureFixture(format);
  roots.push(f.root);
  const pending = f.start();
  await f.waiting;

  expect(f.captured).toHaveLength(1);
  expect(await f.pages.readPageProjection({ ...f.origin, directory: f.directory })).toEqual({ kind: 'waiting' });
  await fs.rm(f.image);
  const attached = await f.collect();
  expect(f.transitions).toEqual(['waiting']);
  await f.pages.answerPage({ sessionId: f.origin.sessionId, callId: f.origin.callId, summary: 'Use 42', data: { selected: 42 } });
  const result = await pending;
  f.complete(result);
  expect(result).toMatchObject({ ok: true, data: { title: 'Calculator result',
    answer: { answered: true, summary: 'Use 42', data: { selected: 42 } },
    artifact: { id: attached.id, publication: 'captured', createdAt: 100, source: f.origin } } });
  expect(await f.pages.readPageProjection({ ...f.origin, directory: f.directory })).toEqual({
    kind: 'answered', summary: 'Use 42', data: { selected: 42 },
  });
  expect(f.transitions).toEqual(['waiting', 'settled']);
  await f.collect();
  f.state.sourceAvailable = false;
  await fs.rm(f.directory, { recursive: true });
  const reconstructed = createNativeArtifacts({ dataDir: f.ownerDataDir, admission: f.admission });
  const retained = await reconstructed.read(f.origin.sessionId, attached.id);
  expect(retained.payload.body).toEqual({ format, content: f.content });
  expect(retained.payload.assets).toEqual([{ source: f.image, status: 'ready', mime: 'image/png', data: f.imageBytes.toString('base64') }]);
  expect((await reconstructed.presented(f.origin.sessionId)).map((entry) => entry.id)).toEqual([attached.id]);
});

it('keeps a plain managed page and its answer outside native capture', async () => {
  const f = await nativeCaptureFixture('html', { plain: true });
  roots.push(f.root);
  const pending = f.start();
  await f.waiting;

  expect(f.captured).toEqual([]);
  await f.pages.answerPage({ sessionId: f.origin.sessionId, callId: f.origin.callId, summary: 'Continue', data: {} });
  const result = await pending;

  expect(result).toMatchObject({ ok: true, data: { answer: { answered: true, summary: 'Continue' } } });
  expect(z.object({ data: z.object({ artifact: z.unknown().optional() }) }).parse(result).data.artifact).toBeUndefined();
  expect(await f.owner.presented(f.origin.sessionId)).toEqual([]);
  expect(f.transitions).toEqual(['waiting', 'settled']);
});

it.each(['scope', 'execution', 'storage'] as const)('does not claim capture or open a wait after a managed %s failure', async (failure: 'scope' | 'execution' | 'storage') => {
  const f = await nativeCaptureFixture('html', { wrongExecution: failure === 'execution', failWrite: failure === 'storage' });
  roots.push(f.root);
  if (failure === 'scope') f.state.current = { ...f.state.current, bot: { ...f.state.current.bot, projects: {} } };

  const result = await f.start();

  expect(result.ok).toBe(false);
  expect(result.data).toBeUndefined();
  expect(f.captured).toEqual([]);
  expect(f.transitions).toEqual([]);
  f.state.current = { ...f.state.current, bot: { ...f.state.current.bot, projects: { project: 'pr' } } };
  await expect(f.capture.manifest(nativeArtifactCaptureScope({ binding: f.binding, origin: f.origin }),
    artifactIdFor(f.origin)))
    .rejects.toMatchObject({ code: 'BOT_ARTIFACT_NOT_FOUND' });
  expect(await f.owner.presented(f.origin.sessionId)).toEqual([]);
});

it('reuses durable captured assets after execution-side files disappear', async () => {
  const f = await nativeCaptureFixture();
  roots.push(f.root);
  const pending = f.start();
  await f.waiting;
  const manifest = nativeArtifactManifestSchema.parse(f.captured[0]);
  await fs.rm(f.image);

  const replay = await f.capture.capture({
    body: { format: 'html', content: f.content }, title: 'Calculator result', artifactFor: 'result', awaitAnswer: true,
  }, { ...f.origin, directory: f.directory });

  expect(replay?.id).toBe(manifest.metadata.id);
  expect(await f.capture.manifest(nativeArtifactCaptureScope({ binding: f.binding, origin: f.origin }), manifest.metadata.id)).toEqual(manifest);
  await f.pages.answerPage({ sessionId: f.origin.sessionId, callId: f.origin.callId, summary: 'Continue', data: {} });
  await pending;
  expect(f.transitions).toEqual(['waiting', 'settled']);
});

it('keeps a durable snapshot after notification failure without claiming retention or opening a wait', async () => {
  const f = await nativeCaptureFixture('html', { failNotification: true });
  roots.push(f.root);

  const result = await f.start();
  f.complete(result);

  expect(result.ok).toBe(false);
  expect(result.data).toBeUndefined();
  expect(f.captured).toEqual([]);
  expect(f.transitions).toEqual([]);
  const manifest = await f.capture.manifest(nativeArtifactCaptureScope({ binding: f.binding, origin: f.origin }), artifactIdFor(f.origin));
  expect(manifest.metadata).toMatchObject({ source: f.origin, createdAt: 100, requirement: 'result' });
  await expect(f.collect()).rejects.toMatchObject({ code: 'BOT_NATIVE_ARTIFACT_RESULT_REQUIRED' });
  expect(await f.owner.presented(f.origin.sessionId)).toEqual([]);
});
