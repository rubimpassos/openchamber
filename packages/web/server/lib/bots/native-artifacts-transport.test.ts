import fs from 'node:fs/promises';
import { afterEach, expect, it } from 'vitest';
import { BOT_ARTIFACT_CHUNK_BYTES, BOT_ARTIFACT_PAYLOAD_BYTES, artifactIdFor } from './artifacts-contract.js';
import { artifactChunkReplySchema, BOT_ARTIFACT_REPLY_BYTES, BOT_ARTIFACT_INPUT_BYTES } from '../agent-server/bot-artifact-service-contract.js';
import { createNativeArtifacts } from './native-artifacts.js';
import { createNativeArtifactTransport } from './native-artifacts-transport.js';
import { nativeTransportFixture } from './native-artifacts-transport.test-support.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const f = await nativeTransportFixture();
  roots.push(f.root);
  return f;
}

it('collects durable captured bytes through authenticated bounded chunks and retains the judgment projection after source cleanup', async () => {
  const f = await fixture();

  const attached = await f.collect();
  await fs.rm(f.captureDirectory, { recursive: true });
  await fs.rm(f.sourceDirectory, { recursive: true });
  const reconstructed = createNativeArtifacts({ dataDir: f.root, admission: f.admission });
  const saved = await reconstructed.read(f.scope.origin.sessionId, attached.id);

  expect(saved.bytes).toEqual(f.captured.bytes);
  expect(saved.manifest).toEqual(f.captured.manifest);
  expect(f.responseSizes).toHaveLength(3);
  expect(f.responseSizes.every((size) => size <= BOT_ARTIFACT_REPLY_BYTES)).toBe(true);
  expect(await reconstructed.presented(f.scope.origin.sessionId)).toEqual([{
    id: f.captured.manifest.metadata.id, payloadDigest: f.captured.manifest.payloadDigest,
    requirement: 'result', title: 'Calculator result', createdAt: 100, content: f.render.body.content.slice(0, 20_000),
  }]);
});

it('requires authenticated transport and completes an explicit retry after authentication is restored', async () => {
  const f = await fixture();
  f.authentication.allowed = false;

  await expect(f.collect()).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED', status: 401 });

  expect(await f.owner.presented(f.scope.origin.sessionId)).toEqual([]);
  f.authentication.allowed = true;
  expect((await f.collect()).publication).toBe('attached');
});

const differentAssociations = ['root', 'message', 'call', 'round', 'directory', 'space'] as const;
it.each(differentAssociations)('refuses a request with a different captured %s association', async (association: typeof differentAssociations[number]) => {
  const f = await fixture();
  const scope = structuredClone(f.scope);
  switch (association) {
    case 'root': {
      scope.binding.sessionId = 'ses_other';
      scope.binding.source.sessionId = 'ses_other';
      scope.origin.sessionId = 'ses_other';
      break;
    }
    case 'message': scope.origin.messageId = 'msg_other'; break;
    case 'call': scope.origin.callId = 'call_other'; break;
    case 'round': scope.binding.producingScope = 'b'.repeat(64); break;
    case 'directory': scope.binding.directory = '/spaces/abcdef123456/other'; break;
    case 'space': scope.binding.spaceId = 'fedcba654321'; break;
    default: association satisfies never;
  }

  await expect(f.service.request('pull', JSON.stringify({ ...scope, offset: 0 }), AbortSignal.timeout(30_000)))
    .rejects.toMatchObject({ code: 'BOT_ARTIFACT_BINDING_MISMATCH' });

  expect(await f.owner.presented(f.scope.origin.sessionId)).toEqual([]);
});

it('leaves an interrupted transfer unattached and retries the same durable capture after service reconstruction', async () => {
  const f = await fixture();
  const controller = new AbortController();
  const interrupted = createNativeArtifactTransport({ request: async (operation, body, signal) => {
    const reply = await f.service.request(operation, body, signal);
    if (operation === 'chunk') controller.abort();
    return reply;
  } });

  await expect(f.collect({ transport: interrupted, signal: controller.signal })).rejects.toThrow();

  expect(await f.owner.presented(f.scope.origin.sessionId)).toEqual([]);
  const transport = createNativeArtifactTransport({ request: f.rebuildService().request });
  const attached = await f.collect({ transport });
  expect((await f.owner.read(f.scope.origin.sessionId, attached.id)).bytes).toEqual(f.captured.bytes);
});

const invalidChunkFields = ['id', 'offset', 'digest', 'length'] as const;
it.each(invalidChunkFields)('rejects a stale or incomplete chunk %s without attaching evidence', async (condition: typeof invalidChunkFields[number]) => {
  const f = await fixture();
  const incomplete = createNativeArtifactTransport({ request: async (operation, body, signal) => {
    const reply = await f.service.request(operation, body, signal);
    if (operation !== 'chunk') return reply;
    const chunk = artifactChunkReplySchema.parse(reply);
    switch (condition) {
      case 'id': return { ...chunk, id: artifactIdFor({ sessionId: 'ses_native', callId: 'call_previous' }) };
      case 'offset': return { ...chunk, offset: chunk.offset + 1 };
      case 'digest': return { ...chunk, payloadDigest: '0'.repeat(64) };
      case 'length': return { ...chunk, data: Buffer.from(chunk.data, 'base64').subarray(0, -1).toString('base64') };
      default: condition satisfies never; throw new Error('Unknown chunk condition');
    }
  } });

  await expect(f.collect({ transport: incomplete })).rejects.toMatchObject({ code: 'BOT_ARTIFACT_CHUNK_MISMATCH' });

  expect(await f.owner.presented(f.scope.origin.sessionId)).toEqual([]);
});

it('serves at most the shared chunk cap and refuses an offset beyond the captured bytes', async () => {
  const f = await fixture();
  const input = { ...f.scope, id: artifactIdFor(f.scope.origin), callId: f.scope.origin.callId };

  const first = await f.transport.chunk({ ...input, offset: 0 });
  const last = await f.transport.chunk({ ...input, offset: BOT_ARTIFACT_CHUNK_BYTES });

  expect(Buffer.from(first.data, 'base64')).toHaveLength(BOT_ARTIFACT_CHUNK_BYTES);
  expect(Buffer.from(last.data, 'base64')).toHaveLength(f.captured.bytes.length - BOT_ARTIFACT_CHUNK_BYTES);
  await expect(f.transport.chunk({ ...input, offset: f.captured.bytes.length })).rejects.toMatchObject({ code: 'BOT_ARTIFACT_CHUNK_INVALID' });
});

it('enforces the shared reply byte limit before accepting a transport response', async () => {
  const f = await fixture();
  const oversized = createNativeArtifactTransport({ request: async () => ({ incomplete: 'x'.repeat(BOT_ARTIFACT_REPLY_BYTES) }) });

  await expect(f.collect({ transport: oversized })).rejects.toMatchObject({ code: 'BOT_ARTIFACT_RESPONSE_TOO_LARGE' });

  expect(await f.owner.presented(f.scope.origin.sessionId)).toEqual([]);
});

it('rejects a payload length beyond the shared total cap before requesting chunks', async () => {
  const f = await fixture();
  const oversized = createNativeArtifactTransport({ request: async () => ({
    entries: [{ ...f.captured.manifest, payloadBytes: BOT_ARTIFACT_PAYLOAD_BYTES + 1 }], nextOffset: null,
  }) });

  await expect(f.collect({ transport: oversized })).rejects.toThrow();

  expect(await f.owner.presented(f.scope.origin.sessionId)).toEqual([]);
});

it('rejects an oversized private request before parsing or serving captured data', async () => {
  const f = await fixture();

  await expect(f.service.request('pull', ' '.repeat(BOT_ARTIFACT_INPUT_BYTES + 1), AbortSignal.timeout(30_000)))
    .rejects.toMatchObject({ code: 'BOT_ARTIFACT_INPUT_INVALID' });

  expect(await f.owner.presented(f.scope.origin.sessionId)).toEqual([]);
});

it('rechecks the current grant for each chunk and preserves the capture for a later admitted retry', async () => {
  const f = await fixture();
  const original = f.state.current;
  const revoked = createNativeArtifactTransport({ request: async (operation, body, signal) => {
    const reply = await f.service.request(operation, body, signal);
    if (operation === 'pull') f.state.current = { ...original, bot: { ...original.bot, projects: {} } };
    return reply;
  } });

  await expect(f.collect({ transport: revoked })).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });

  f.state.current = original;
  expect(await f.owner.presented(f.scope.origin.sessionId)).toEqual([]);
  expect((await f.collect()).publication).toBe('attached');
});

it('refuses attachment when the producing scope advances after the final chunk', async () => {
  const f = await fixture();
  const original = f.state.current;
  const advanced = createNativeArtifactTransport({ request: async (operation, body, signal) => {
    const reply = await f.service.request(operation, body, signal);
    if (operation === 'chunk') {
      const chunk = artifactChunkReplySchema.parse(reply);
      if (chunk.offset + Buffer.from(chunk.data, 'base64').length === f.captured.bytes.length) {
        f.state.current = { ...original, binding: { ...original.binding, producingScope: 'b'.repeat(64) } };
      }
    }
    return reply;
  } });

  await expect(f.collect({ transport: advanced })).rejects.toMatchObject({ code: 'BOT_NATIVE_ARTIFACT_SCOPE_CHANGED' });

  f.state.current = original;
  expect(await f.owner.presented(f.scope.origin.sessionId)).toEqual([]);
});
