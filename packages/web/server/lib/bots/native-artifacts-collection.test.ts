import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { artifactIdFor, BotArtifactError } from './artifacts-contract.js';
import { nativeAuthorityFixture } from './native-artifacts-authority.test-support.js';
import { createNativeArtifactOriginAuthority } from './native-artifacts-authority.js';
import { createNativeArtifactCapture } from './native-artifacts-capture.js';
import { createNativeArtifactCollection } from './native-artifacts-collection.js';
import type { NativeArtifactOrigin } from './native-artifacts-contract.js';
import { createNativeArtifactService, createNativeArtifactTransport } from './native-artifacts-transport.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true }))); });

async function fixture() {
  const f = await nativeAuthorityFixture();
  roots.push(f.root);
  const captureDirectory = path.join(f.root, 'execution-data');
  const boundary = { authenticate: async () => {}, notify: async () => {} };
  const requests: string[] = [];
  const captureFor = async (authority: ReturnType<typeof f.build>) => {
    const binding = await authority.admission.withCurrent(f.origin.sessionId, async (current) => current.binding);
    return createNativeArtifactCapture({
      dataDir: captureDirectory, admission: authority.admission,
      execution: { spaceId: binding.spaceId, directory: binding.directory }, onCaptured: () => boundary.notify(),
    });
  };
  const record = async (origin: NativeArtifactOrigin, captured = true) => {
    const message = f.messages.get(f.origin.messageId);
    if (!message) throw new Error('Calculator source message is missing');
    f.messages.set(origin.messageId, { ...message, id: origin.messageId, content: [{ ...f.tool, id: origin.callId }] });
    const render = await f.authority.admit(origin);
    if (captured) {
      const capture = await captureFor(f.authority);
      await capture.capture({ body: render.body, title: render.title, artifactFor: render.requirement, awaitAnswer: true },
        { ...origin, directory: render.binding.directory });
    }
    return render;
  };
  const build = async () => {
    const authority = f.build();
    const capture = await captureFor(authority);
    return createNativeArtifactCollection({
      dataDir: f.dataDir, authority,
      transportFor: async (scope) => {
        const service = createNativeArtifactService({ scope, capture, admission: authority.admission,
          assertAuthenticated: () => boundary.authenticate() });
        return createNativeArtifactTransport({ request: (operation, body, signal) => {
          requests.push(operation);
          return service.request(operation, body, signal);
        } });
      },
    });
  };
  const current = await f.authority.admission.withCurrent(f.origin.sessionId, async (value) => value.binding);
  return { ...f, captureDirectory, boundary, requests, record, collection: build, spaceId: current.spaceId };
}

it('recovers a calculator capture after a failed wake and restart, then reads retained bytes without source or capture', async () => {
  const f = await fixture();
  f.boundary.notify = async () => { throw new Error('Wake was lost'); };
  await expect(f.record(f.origin)).rejects.toThrow('Wake was lost');
  f.messages.clear();
  const collection = await f.collection();

  const [attached] = await collection.collect({ spaceId: f.spaceId });

  expect(attached).toMatchObject({ id: artifactIdFor(f.origin), publication: 'attached' });
  const expected = Buffer.from(JSON.stringify({ version: 1, body: { format: 'html', content: f.input.html }, assets: [] }));
  expect((await collection.artifacts.read(f.origin.sessionId, artifactIdFor(f.origin))).bytes).toEqual(expected);
  expect(f.requests).toEqual(['pull', 'chunk']);
  await fs.rm(f.captureDirectory, { recursive: true });
  const restarted = await f.collection();
  expect(await restarted.collect({ spaceId: f.spaceId, artifactId: artifactIdFor(f.origin) })).toEqual([attached]);
  expect((await restarted.artifacts.read(f.origin.sessionId, artifactIdFor(f.origin))).bytes).toEqual(expected);
  expect(f.requests).toEqual(['pull', 'chunk']);
});

const wakeCases = ['wrong-space', 'unknown-wake', 'other-root-wake'] as const;
it.each(wakeCases)(
  'selects only admitted origins for %s before contacting captured transport', async (condition: typeof wakeCases[number]) => {
    const f = await fixture();
    await f.record(f.origin);
    const collection = await f.collection();

    switch (condition) {
      case 'wrong-space':
        await expect(collection.collect({ spaceId: 'fedcba654321', artifactId: artifactIdFor(f.origin) }))
          .rejects.toMatchObject({ code: 'BOT_ARTIFACT_BINDING_MISMATCH' });
        break;
      case 'unknown-wake':
        await expect(collection.collect({ spaceId: f.spaceId, artifactId: 'child-selected-value' })).resolves.toEqual([]);
        break;
      case 'other-root-wake':
        await expect(collection.collect({ spaceId: f.spaceId, artifactId: artifactIdFor({ ...f.origin, sessionId: 'other-root' }) }))
          .resolves.toEqual([]);
        break;
      default: condition satisfies never;
    }

    expect(f.requests).toEqual([]);
    expect(await collection.artifacts.presented(f.origin.sessionId)).toEqual([]);
  },
);

it('refuses an auxiliary root even in the same Space without attempting a transfer', async () => {
  const f = await fixture();
  const sessionId = await f.auxiliary();
  const authority = createNativeArtifactOriginAuthority({
    dataDir: f.dataDir, sessionId, work: f.work, placement: f.placement, readBot: f.readBot,
  });
  const collection = createNativeArtifactCollection({ dataDir: f.dataDir, authority,
    transportFor: async () => { throw new Error('An auxiliary must not request captured bytes'); } });

  await expect(collection.collect({ spaceId: f.spaceId })).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });
});

it('continues bounded recovery past missing capture and preserves both earlier and later evidence', async () => {
  const f = await fixture();
  await f.record(f.origin, false);
  const prior = { ...f.origin, messageId: 'msg_prior', callId: 'call_prior' };
  await f.record(prior);
  const collection = await f.collection();
  await collection.collect({ spaceId: f.spaceId, artifactId: artifactIdFor(prior) });
  const before = await collection.artifacts.read(f.origin.sessionId, artifactIdFor(prior));
  const later = { ...f.origin, messageId: 'msg_later', callId: 'call_later' };
  await f.record(later);
  const unadmitted = { ...f.origin, messageId: 'msg_unadmitted', callId: 'call_unadmitted' };
  const source = f.messages.get(f.origin.messageId);
  if (!source) throw new Error('Calculator source message is missing');
  f.messages.set(unadmitted.messageId, { ...source, id: unadmitted.messageId, content: [{ ...f.tool, id: unadmitted.callId }] });
  f.messages.clear();
  const restarted = await f.collection();

  await expect(restarted.collect({ spaceId: f.spaceId })).rejects.toMatchObject({
    errors: [expect.objectContaining({ code: 'BOT_ARTIFACT_NOT_FOUND' })],
  });

  expect((await restarted.artifacts.presented(f.origin.sessionId)).map(({ id }) => id).sort())
    .toEqual([artifactIdFor(prior), artifactIdFor(later)].sort());
  expect((await restarted.artifacts.read(f.origin.sessionId, artifactIdFor(prior))).bytes).toEqual(before.bytes);
  await expect(restarted.artifacts.read(f.origin.sessionId, artifactIdFor(f.origin))).rejects.toMatchObject({ code: 'BOT_ARTIFACT_NOT_FOUND' });
  await expect(restarted.collect({ spaceId: f.spaceId, artifactId: artifactIdFor(unadmitted) })).resolves.toEqual([]);
});

it('rechecks current requirements on retained evidence and preserves it when collection is refused', async () => {
  const f = await fixture();
  await f.record(f.origin);
  const collection = await f.collection();
  await collection.collect({ spaceId: f.spaceId });
  const before = await collection.artifacts.read(f.origin.sessionId, artifactIdFor(f.origin));
  const config = await f.config.readDefinitions(['project']);
  await f.config.saveDefinitions(config.definitions.map((bot) => ({ ...bot, artifacts: [] })), config.revision);

  await expect(collection.collect({ spaceId: f.spaceId })).rejects.toMatchObject({
    errors: [expect.objectContaining({ code: 'BOT_ARTIFACT_REQUIREMENT_INVALID' })],
  });

  expect((await collection.artifacts.read(f.origin.sessionId, artifactIdFor(f.origin))).bytes).toEqual(before.bytes);
  expect(f.requests).toEqual(['pull', 'chunk']);
});

it('refuses retained reuse when the requirement changes after source verification', async () => {
  const f = await fixture();
  await f.record(f.origin);
  const original = await f.collection();
  await original.collect({ spaceId: f.spaceId });
  const authority = f.build();
  const collection = createNativeArtifactCollection({
    dataDir: f.dataDir,
    authority: { ...authority, admission: {
      ...authority.admission,
      readVerifiedRender: async (origin) => {
        const verified = await authority.admission.readVerifiedRender(origin);
        const config = await f.config.readDefinitions(['project']);
        await f.config.saveDefinitions(config.definitions.map((bot) => ({ ...bot, artifacts: [] })), config.revision);
        return verified;
      },
    } },
    transportFor: async () => { throw new Error('Retained evidence must not request captured bytes'); },
  });

  await expect(collection.collect({ spaceId: f.spaceId })).rejects.toMatchObject({
    errors: [expect.objectContaining({ code: 'BOT_ARTIFACT_REQUIREMENT_INVALID' })],
  });

  expect((await original.artifacts.read(f.origin.sessionId, artifactIdFor(f.origin))).payload.body.content).toBe(f.input.html);
});

const transferOutcomes = ['success', 'refusal'] as const;
it.each(transferOutcomes)('drains an in-flight captured transfer through %s', async (outcome: typeof transferOutcomes[number]) => {
  const f = await fixture();
  await f.record(f.origin);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  f.boundary.authenticate = async () => {
    entered.resolve();
    await release.promise;
    if (outcome === 'refusal') throw new BotArtifactError('AUTHENTICATION_REQUIRED', 401);
  };
  const collection = await f.collection();
  const pending = collection.collect({ spaceId: f.spaceId });
  const collected = Promise.allSettled([pending]);
  await entered.promise;

  const drained = collection.flush();
  release.resolve();

  switch (outcome) {
    case 'success':
      await drained;
      expect((await collection.artifacts.read(f.origin.sessionId, artifactIdFor(f.origin))).payload.body.content).toBe(f.input.html);
      expect(await collected).toMatchObject([{ status: 'fulfilled' }]);
      break;
    case 'refusal':
      await expect(drained).rejects.toThrow('Native artifact shutdown could not fully drain');
      expect(await collected).toMatchObject([{ status: 'rejected' }]);
      expect(await collection.artifacts.presented(f.origin.sessionId)).toEqual([]);
      break;
    default: outcome satisfies never;
  }
});
