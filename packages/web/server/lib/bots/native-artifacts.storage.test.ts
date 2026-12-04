import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { BOT_ARTIFACT_CATALOG_BYTES } from './artifacts-contract.js';
import { captureNativeArtifact, nativeArtifactRenderSchema } from './native-artifacts-contract.js';
import { nativeArtifactFixture } from './native-artifacts.test-support.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true }))); });

const invalidCatalogs = ['malformed', 'unsupported', 'over budget'] as const;
it.each(invalidCatalogs)('fails a %s native catalog read without treating it as empty or overwriting it', async (condition: typeof invalidCatalogs[number]) => {
  const f = await nativeArtifactFixture();
  roots.push(f.root);
  await f.owner.attach(f.render.origin, f.captured);
  const directory = path.join(f.root, 'bots', 'artifacts', 'catalogs');
  const name = (await fs.readdir(directory)).find((file) => file.endsWith('.json'));
  if (!name) throw new Error('The attached catalog is missing');
  const file = path.join(directory, name);
  const original = await fs.readFile(file);
  const invalid = (() => {
    switch (condition) {
      case 'malformed': return Buffer.from('{');
      case 'unsupported': return Buffer.from('{"version":2,"entries":[]}');
      case 'over budget': return Buffer.alloc(BOT_ARTIFACT_CATALOG_BYTES + 1, ' ');
      default: condition satisfies never; throw new Error('Unknown catalog condition');
    }
  })();
  await fs.writeFile(file, invalid);

  await expect(f.owner.presented(f.render.origin.sessionId)).rejects.toThrow();
  await expect(f.owner.attach(f.render.origin, f.captured)).rejects.toThrow();

  expect((await fs.readFile(file)).equals(invalid)).toBe(true);
  await fs.writeFile(file, original);
  expect((await f.owner.read(f.render.origin.sessionId, f.captured.manifest.metadata.id)).bytes).toEqual(f.captured.bytes);
});

it('rejects an incomplete payload without disturbing a previously attached artifact', async () => {
  const f = await nativeArtifactFixture();
  roots.push(f.root);
  await f.owner.attach(f.render.origin, f.captured);
  const next = nativeArtifactRenderSchema.parse({ ...f.render, origin: { ...f.render.origin, callId: 'call_next' } });
  await f.record(next);
  const captured = captureNativeArtifact(next);

  await expect(f.owner.attach(next.origin, { ...captured, bytes: captured.bytes.subarray(0, -1) }))
    .rejects.toMatchObject({ code: 'BOT_ARTIFACT_PAYLOAD_CHANGED' });

  expect((await f.owner.presented(f.render.origin.sessionId)).map((entry) => entry.id)).toEqual([f.captured.manifest.metadata.id]);
});
