import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createNativeArtifacts } from './native-artifacts.js';
import { captureNativeArtifact, nativeArtifactRenderSchema } from './native-artifacts-contract.js';
import { createBotArtifactCapture } from './artifacts-capture.js';
import { createBotArtifactStore } from './artifacts-store.js';
import { createBotStore } from './store.js';
import { createBotItem } from './schema.js';
import { hash, nativeArtifactFixture } from './native-artifacts.test-support.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const result = await nativeArtifactFixture();
  roots.push(result.root);
  return result;
}

const formats = ['html', 'ui'] as const;
it.each(formats)('retains %s bytes and bounded judgment evidence after native source removal and reconstruction', async (format: typeof formats[number]) => {
  const f = await fixture();
  const content = format === 'html' ? `<p>${'42 '.repeat(10_000)}</p>` : `root = Text("${'42 '.repeat(10_000)}")`;
  const render = nativeArtifactRenderSchema.parse({ ...f.render, body: { format, content }, interaction: 'awaitAnswer' });
  await f.record(render);
  const captured = captureNativeArtifact(render);
  expect(await f.owner.presented(render.origin.sessionId)).toEqual([]);

  const attached = await f.owner.attach(render.origin, captured);
  await fs.rm(f.sourceDirectory, { recursive: true });
  const reconstructed = createNativeArtifacts({ dataDir: f.root, admission: f.admission });
  const saved = await reconstructed.read(render.origin.sessionId, attached.id);

  expect(attached.publication).toBe('attached');
  expect(saved.bytes).toEqual(captured.bytes);
  expect(saved.manifest).toEqual(captured.manifest);
  expect(saved.payload.body).toEqual({ format, content });
  expect(await reconstructed.presented(render.origin.sessionId)).toEqual([{
    id: `artifact_${hash(JSON.stringify(['ses_native', 'call_render']))}`,
    payloadDigest: hash(Buffer.from(JSON.stringify({ version: 1, body: { format, content }, assets: [] }))),
    requirement: 'result', title: 'Calculator result', createdAt: 100, content: content.slice(0, 20_000),
  }]);
});

it('keeps native attachments separate from existing legacy IDs, input digests and archived item bytes', async () => {
  const f = await fixture();
  const items = createBotStore({ projectsDirPath: path.join(f.root, 'projects'), now: () => 100 });
  const item = createBotItem({ id: 'old_item', botId: 'bot', source: { kind: 'manual', id: 'old' }, title: 'Old result' });
  await items.update('project', (snapshot) => ({ snapshot: { ...snapshot, items: [item] } }));
  await items.update('project', (snapshot) => ({ snapshot: { ...snapshot,
    items: snapshot.items.map((entry) => ({ ...entry, state: 'stopped' as const, finishedAt: 1 })) } }));
  await items.archive('project');
  const archiveFile = path.join(path.dirname(items.filePathFor('project')), 'bots-archive', '1970-01.jsonl');
  const archive = await fs.readFile(archiveFile);
  const binding = { projectId: 'project', botId: 'bot', itemId: 'old_item',
    sessionId: 'ses_native', directory: f.root, producer: { role: 'conversation' as const } };
  const legacy = createBotArtifactStore({ directory: path.join(f.root, 'bots', 'artifacts') });
  const capture = createBotArtifactCapture({ dataDir: f.root, resolveSession: async () => binding,
    onCaptured: async () => {}, now: () => 100,
    publish: async (manifest, bytes) => (await legacy.write(['item', 'project', 'old_item'], manifest, bytes)).metadata });
  const body = { format: 'html' as const, content: '<p>Old result</p>' };
  await capture.capture({ title: 'Old result', body }, { sessionId: binding.sessionId, callId: 'call_render', directory: f.root });
  const previous = await legacy.manifest(['item', 'project', 'old_item'], f.captured.manifest.metadata.id);
  const serialized = JSON.stringify(previous);
  const legacyBytes = Buffer.from(JSON.stringify({ version: 1, body, assets: [] }));
  const expectedId = `artifact_${hash(JSON.stringify(['ses_native', 'call_render']))}`;
  const expectedInput = hash(JSON.stringify({ binding, body, kind: 'evidence', title: 'Old result', interaction: 'none' }));

  await f.owner.attach(f.render.origin, f.captured);

  expect(JSON.stringify(await legacy.manifest(['item', 'project', 'old_item'], previous.metadata.id))).toBe(serialized);
  expect(serialized).toBe(JSON.stringify({
    version: 1, binding, metadata: { id: expectedId, kind: 'evidence', title: 'Old result', createdAt: 100,
      source: { sessionId: 'ses_native', callId: 'call_render', producer: { role: 'conversation' } },
      interaction: 'none', incompleteAssets: [] },
    inputDigest: expectedInput, payloadDigest: hash(legacyBytes), payloadBytes: legacyBytes.length,
  }));
  expect((await legacy.payload(previous)).payload).toEqual({ version: 1, body, assets: [] });
  expect(await fs.readFile(archiveFile)).toEqual(archive);
  expect((await items.readArchive('project')).map((entry) => entry.id)).toEqual(['old_item']);
});

const invalidOwnerStates = [
  ['disabled', 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['revoked', 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['requirement removed', 'BOT_ARTIFACT_REQUIREMENT_INVALID'],
  ['round advanced', 'BOT_NATIVE_ARTIFACT_SCOPE_CHANGED'],
] as const;
it.each(invalidOwnerStates)('refuses attachment when current owner state is %s without retaining a claim', async (...[condition, code]: typeof invalidOwnerStates[number]) => {
  const f = await fixture();
  const original = f.state.current;
  switch (condition) {
    case 'disabled': f.state.current = { ...original, bot: { ...original.bot, enabled: false } }; break;
    case 'revoked': f.state.current = { ...original, bot: { ...original.bot, projects: {} } }; break;
    case 'requirement removed': f.state.current = { ...original, bot: { ...original.bot, artifacts: [] } }; break;
    case 'round advanced': f.state.current = { ...original, binding: { ...original.binding, producingScope: 'b'.repeat(64) } }; break;
    default: condition satisfies never;
  }

  await expect(f.owner.attach(f.render.origin, f.captured)).rejects.toMatchObject({ code });

  f.state.current = original;
  expect(await f.owner.presented(f.render.origin.sessionId)).toEqual([]);
});

it('requires the exact native message and call even when the same work root is current', async () => {
  const f = await fixture();
  const later = nativeArtifactRenderSchema.parse({ ...f.render, origin: { ...f.render.origin, messageId: 'msg_later', callId: 'call_later' } });
  await f.record(later);

  await expect(f.owner.attach(later.origin, f.captured)).rejects.toMatchObject({ code: 'BOT_ARTIFACT_BINDING_MISMATCH' });

  expect(await f.owner.presented(f.render.origin.sessionId)).toEqual([]);
});

it('compares attached bytes with the independently retained native render input', async () => {
  const f = await fixture();
  const revised = captureNativeArtifact({ ...f.render, body: { format: 'html', content: '<p>Result pending</p>' } });

  await expect(f.owner.attach(f.render.origin, revised)).rejects.toMatchObject({ code: 'BOT_NATIVE_ARTIFACT_SOURCE_MISMATCH' });

  expect(await f.owner.presented(f.render.origin.sessionId)).toEqual([]);
});

it('retains earlier rounds for reading while presenting only the current producing scope', async () => {
  const f = await fixture();
  await f.owner.attach(f.render.origin, f.captured);
  const next = nativeArtifactRenderSchema.parse({ ...f.render, createdAt: 200,
    binding: { ...f.render.binding, producingScope: 'b'.repeat(64) },
    origin: { ...f.render.origin, callId: 'call_next', messageId: 'msg_next' },
    body: { format: 'html', content: '<p>Next result: 43</p>' } });
  await f.record(next);
  f.state.current = { ...f.state.current, binding: next.binding };
  const captured = captureNativeArtifact(next);

  await f.owner.attach(next.origin, captured);

  expect((await f.owner.presented(next.origin.sessionId)).map((entry) => entry.id)).toEqual([captured.manifest.metadata.id]);
  expect((await f.owner.read(next.origin.sessionId, f.captured.manifest.metadata.id)).bytes).toEqual(f.captured.bytes);
});

it('preserves retained data through grant loss and resumes projection only after access returns', async () => {
  const f = await fixture();
  await f.owner.attach(f.render.origin, f.captured);
  const original = f.state.current;
  f.state.current = { ...original, bot: { ...original.bot, projects: {} } };

  await expect(f.owner.presented(f.render.origin.sessionId)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  await expect(f.owner.read(f.render.origin.sessionId, f.captured.manifest.metadata.id)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });

  f.state.current = original;
  expect((await f.owner.read(f.render.origin.sessionId, f.captured.manifest.metadata.id)).bytes).toEqual(f.captured.bytes);
});

it('reuses an identical attachment and preserves the first immutable receipt on a changed retry', async () => {
  const f = await fixture();
  await f.owner.attach(f.render.origin, f.captured);
  const before = (await f.owner.read(f.render.origin.sessionId, f.captured.manifest.metadata.id)).manifest;
  const replay = await f.owner.attach(f.render.origin, f.captured);
  const changed = nativeArtifactRenderSchema.parse({ ...f.render, createdAt: 101 });
  await f.record(changed);

  await expect(f.owner.attach(changed.origin, captureNativeArtifact(changed))).rejects.toMatchObject({ code: 'BOT_ARTIFACT_CONTENT_CONFLICT' });

  expect(replay.id).toBe(before.metadata.id);
  expect((await f.owner.read(f.render.origin.sessionId, replay.id)).manifest).toEqual(before);
});

it('preserves the old catalog after failed attachment and permits an explicit identical retry', async () => {
  const f = await fixture();
  await f.owner.attach(f.render.origin, f.captured);
  const next = nativeArtifactRenderSchema.parse({ ...f.render, createdAt: 200, origin: { ...f.render.origin, callId: 'call_next' } });
  await f.record(next);
  const snapshot = captureNativeArtifact(next);
  let fail = true;
  const unreliable = createNativeArtifacts({ dataDir: f.root, admission: f.admission,
    fsImpl: { ...fs, rename: async (...args) => { if (fail) throw new Error('Catalog unavailable'); return fs.rename(...args); } } });

  await expect(unreliable.attach(next.origin, snapshot)).rejects.toThrow('Catalog unavailable');

  expect((await f.owner.presented(next.origin.sessionId)).map((entry) => entry.id)).toEqual([f.captured.manifest.metadata.id]);
  fail = false;
  await unreliable.attach(next.origin, snapshot);
  expect((await f.owner.presented(next.origin.sessionId)).map((entry) => entry.id)).toEqual([
    f.captured.manifest.metadata.id, snapshot.manifest.metadata.id,
  ]);
});
