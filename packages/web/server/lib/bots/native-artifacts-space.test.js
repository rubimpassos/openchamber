import { expect, it } from 'vitest';
import { classifySpacePath } from '../spaces/dispatcher.js';
import { readBoundedBody } from '../agent-server/agent-upstream.js';
import { BOT_ARTIFACT_INPUT_BYTES, BOT_ARTIFACT_REPLY_BYTES } from '../agent-server/bot-artifact-service-contract.js';
import { BOT_ARTIFACT_CHUNK_BYTES, artifactIdFor } from './artifacts-contract.js';
import { createNativeArtifacts } from './native-artifacts.js';
import { collectNativeArtifact } from './native-artifacts-transport.js';
import { createNativeArtifactSpaceTransport, NATIVE_ARTIFACT_SPACE_ROUTE } from './native-artifacts-space.js';
import { managedHarness } from './native-artifacts-child.tool.test-support.js';
import { inboxHarness } from './native-artifacts-authority.inbox.test-support.js';

async function fixture(large = false) {
  const h = await managedHarness('html', true, true);
  const input = large ? { ...h.input, html: `<p>2 + 3 = 5</p><!--${'\u00e9'.repeat(150_000)}-->` } : h.input;
  h.fixture.tool.state.input = input;
  const pending = h.start(input);
  await h.wait(pending);
  const manifest = await h.manifest();
  const scope = { binding: manifest.binding, origin: manifest.metadata.source };
  const captured = [];
  for (let offset = 0; offset < manifest.payloadBytes; offset += BOT_ARTIFACT_CHUNK_BYTES) {
    captured.push(await h.child.nativeArtifacts.chunk(manifest, offset));
  }
  const owner = createNativeArtifacts({ dataDir: h.fixture.dataDir, admission: h.fixture.authority.admission });
  const transport = createNativeArtifactSpaceTransport({ host: h.fixture.host, scope, admission: h.fixture.authority.admission });
  const request = async (operation, body) => {
    const response = await h.fixture.host.dispatcher.requestInside(scope.binding.spaceId, {
      method: 'POST', path: `${NATIVE_ARTIFACT_SPACE_ROUTE}/${operation}`, headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body), timeoutMs: 30_000,
    });
    return { status: response.statusCode, headers: response.headers,
      body: JSON.parse(await readBoundedBody(response, BOT_ARTIFACT_REPLY_BYTES)) };
  };
  return { ...h, pending, readManifest: h.manifest, manifest, scope, owner, transport, request, bytes: Buffer.concat(captured),
    expectedBytes: Buffer.from(JSON.stringify({ version: 1, body: { format: 'html', content: input.html }, assets: [] })) };
}

it('keeps only the native artifact family private in the fixed dispatcher policy', () => {
  for (const path of [
    '/api/openchamber/bots/artifacts/native',
    '/api/openchamber/bots/artifacts/native/pull',
    '/api/openchamber/bots/artifacts/native/chunk',
    '/api/openchamber/bots/artifacts/Native/Pull',
  ]) expect(classifySpacePath(path)).toBe('refused_across_boundary');
  for (const path of [
    '/api/openchamber/bots/artifacts',
    '/api/openchamber/bots/artifacts/pull',
    '/api/openchamber/bots/artifacts/chunk',
    '/api/openchamber/bots/artifacts/page',
    '/api/openchamber/bots/artifacts/native-results/pull',
    '/api/session',
  ]) expect(classifySpacePath(path)).toBeNull();
});

it('transfers the real child snapshot in bounded authenticated chunks and compares bytes before actual host attachment', async () => {
  const f = await fixture(true);
  expect(f.bytes).toEqual(f.expectedBytes);
  const page = await f.transport.pull({ ...f.scope, offset: 0 });
  expect(page).toEqual({ entries: [f.manifest], nextOffset: null });
  const first = await f.transport.chunk({ ...f.scope, id: f.manifest.metadata.id, callId: f.scope.origin.callId, offset: 0 });
  expect(Buffer.from(first.data, 'base64')).toHaveLength(BOT_ARTIFACT_CHUNK_BYTES);
  expect(first.payloadDigest).toBe(f.manifest.payloadDigest);
  expect(await f.owner.presented(f.rootSessionId)).toEqual([]);
  const attached = await collectNativeArtifact({ scope: f.scope, transport: f.transport, admission: f.fixture.authority.admission,
    artifacts: { attach: async (origin, snapshot) => {
      expect(snapshot.bytes).toEqual(f.bytes);
      expect(snapshot.manifest).toEqual(f.manifest);
      return f.owner.attach(origin, snapshot);
    } } });
  expect((await f.owner.read(f.rootSessionId, attached.id)).bytes).toEqual(f.expectedBytes);
  expect(f.waits).toEqual(['waiting']);
  await f.answer();
  expect(await f.pending).toMatchObject({ ok: true, data: { artifact: { publication: 'captured' },
    answer: { answered: true, summary: 'Use 5' } } });
});

it('requires the normal child authentication before serving a native capture', async () => {
  const f = await fixture();

  const response = await fetch(`${f.origin}${NATIVE_ARTIFACT_SPACE_ROUTE}/pull`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...f.scope, offset: 0 }),
  });

  expect(response.status).toBe(401);
  const allowed = await f.request('pull', { ...f.scope, offset: 0 });
  expect(allowed.status).toBe(200);
  expect(allowed.headers['cache-control']).toBe('no-store');
  expect(allowed.body.entries).toEqual([f.manifest]);
});

it('renews a rejected cached child session through the normal dispatcher before repeating an idempotent native read', async () => {
  const f = await fixture();
  await f.transport.pull({ ...f.scope, offset: 0 });
  const logins = f.state.logins;
  f.state.refuseNextNative = true;

  const page = await f.transport.pull({ ...f.scope, offset: 0 });

  expect(page.entries).toEqual([f.manifest]);
  expect(f.state.logins).toBe(logins + 1);
});

it('cancels an in-flight authenticated native read before the child responds', async () => {
  const f = await fixture();
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.state.beforeNativeRead = async () => { started.resolve(); await release.promise; };
  const controller = new AbortController();
  const pending = f.transport.pull({ ...f.scope, offset: 0 }, controller.signal);
  try {
    await started.promise;
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });

    expect(await f.owner.presented(f.rootSessionId)).toEqual([]);
  } finally { release.resolve(); }
});

it.each([
  ['message', 404], ['call', 404], ['round', 404], ['directory', 403], ['space', 403],
])('refuses another durable %s selector through the authorized child route', async (association, status) => {
  const f = await fixture();
  const scope = structuredClone(f.scope);
  switch (association) {
    case 'message': scope.origin.messageId = 'msg_other_calculator'; break;
    case 'call': scope.origin.callId = 'call_other_calculator'; break;
    case 'round': scope.binding.producingScope = 'b'.repeat(64); break;
    case 'directory': scope.binding.directory = '/spaces/abcdef123456/other'; break;
    case 'space': scope.binding.spaceId = 'fedcba654321'; break;
    default: throw new Error('Unknown ordinary capture selector');
  }

  const response = await f.request('pull', { ...scope, offset: 0 });

  expect(response.status).toBe(status);
  expect(response.body.entries).toBeUndefined();
  expect(await f.owner.presented(f.rootSessionId)).toEqual([]);
});

it.each(['id', 'call', 'offset'])('refuses an incorrect chunk %s on the actual child snapshot', async (field) => {
  const f = await fixture();
  const input = { ...f.scope, id: f.manifest.metadata.id, callId: f.scope.origin.callId, offset: 0 };
  switch (field) {
    case 'id': input.id = artifactIdFor({ sessionId: f.rootSessionId, callId: 'call_other_calculator' }); break;
    case 'call': input.callId = 'call_other_calculator'; break;
    case 'offset': input.offset = f.manifest.payloadBytes; break;
    default: throw new Error('Unknown ordinary chunk selector');
  }

  const response = await f.request('chunk', input);

  expect(response.status).toBe(400);
  expect(response.body).toEqual({ code: 'BOT_ARTIFACT_CHUNK_INVALID' });
});

it('refuses a nonzero pull cursor and a request beyond the existing byte bound', async () => {
  const f = await fixture();

  const cursor = await f.request('pull', { ...f.scope, offset: 1 });
  const oversized = await f.request('pull', { ...f.scope, note: 'x'.repeat(BOT_ARTIFACT_INPUT_BYTES) });

  expect(cursor.status).toBe(400);
  expect(oversized.status).toBe(400);
  expect(oversized.body).toEqual({ code: 'BOT_ARTIFACT_INPUT_INVALID' });
});

it('does not expose other service operations through the native data route', async () => {
  const f = await fixture();

  const response = await f.request('page', f.scope);

  expect(response.status).toBe(400);
  expect(response.body.entries).toBeUndefined();
});

it('serves retained data after SDK source removal while the host still enforces current grants', async () => {
  const f = await fixture();
  f.fixture.messages.delete(f.scope.origin.messageId);
  const current = await f.fixture.config.readDefinitions(['project']);
  const revoked = current.definitions.map((bot) => ({ ...bot, projects: {} }));
  await f.fixture.config.saveDefinitions(revoked, current.revision);

  const childData = await f.request('pull', { ...f.scope, offset: 0 });
  await expect(f.transport.pull({ ...f.scope, offset: 0 })).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });

  expect(childData.status).toBe(200);
  expect(childData.body.entries).toEqual([f.manifest]);
  await f.fixture.config.saveDefinitions(current.definitions, (await f.fixture.config.readDefinitions(['project'])).revision);
  const attached = await collectNativeArtifact({ scope: f.scope, transport: f.transport,
    admission: f.fixture.authority.admission, artifacts: f.owner });
  expect((await f.owner.read(f.rootSessionId, attached.id)).bytes).toEqual(f.bytes);
});

it('requires the original fixed host scope before contacting the child', async () => {
  const f = await fixture();

  await expect(f.transport.pull({ ...f.scope, origin: { ...f.scope.origin, messageId: 'msg_other_calculator' }, offset: 0 }))
    .rejects.toMatchObject({ code: 'BOT_ARTIFACT_BINDING_MISMATCH' });

  expect(await f.owner.presented(f.rootSessionId)).toEqual([]);
});

it('refuses an admitted origin whose child snapshot has not been captured', async () => {
  const h = await inboxHarness({ authenticated: true });
  try {
    const admitted = await h.fixture.authority.admit(h.fixture.origin);
    const scope = { binding: admitted.binding, origin: admitted.origin };
    const transport = createNativeArtifactSpaceTransport({ host: h.fixture.host, scope, admission: h.fixture.authority.admission });

    await expect(transport.pull({ ...scope, offset: 0 })).rejects.toMatchObject({ response: { status: 404 } });

    const owner = createNativeArtifacts({ dataDir: h.fixture.dataDir, admission: h.fixture.authority.admission });
    expect(await owner.presented(h.rootSessionId)).toEqual([]);
  } finally { await h.close(); }
});

it('preserves capture data on cancellation and stops native reads on child shutdown', async () => {
  const f = await fixture();
  const controller = new AbortController();
  controller.abort();
  await expect(f.transport.pull({ ...f.scope, offset: 0 }, controller.signal)).rejects.toThrow();
  expect(await f.owner.presented(f.rootSessionId)).toEqual([]);
  expect((await f.transport.pull({ ...f.scope, offset: 0 })).entries).toEqual([f.manifest]);
  await f.child.stop();

  const stopped = await f.request('pull', { ...f.scope, offset: 0 });

  expect(stopped.status).toBe(499);
  expect(stopped.body).toEqual({ code: 'BOT_NATIVE_ARTIFACT_CAPTURE_STOPPED' });
  expect((await f.readManifest()).payloadDigest).toBe(f.manifest.payloadDigest);
});
