import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { artifactIdFor } from './artifacts-contract.js';
import { createBotArtifactCapture } from './artifacts-capture.js';
import { nativeArtifactHostFixture } from './native-artifacts-host.test-support.js';
import { createNativeArtifacts } from './native-artifacts.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';

it('routes the captured Space wake through the real local host and retains exact child calculator bytes', async () => {
  const f = await nativeArtifactHostFixture();
  try {
    const pending = f.start();
    await f.wait(pending);

    await f.host.nativeArtifacts.flush();

    const saved = await f.host.nativeArtifacts.read(f.rootSessionId, artifactIdFor(f.fixture.origin));
    expect(saved.bytes).toEqual(Buffer.from(JSON.stringify({
      version: 1, body: { format: 'html', content: f.content }, assets: [],
    })));
    expect(f.peer.requests.map(({ spaceId, path }) => [spaceId, path.split('/').at(-1)]))
      .toEqual([['abcdef123456', 'pull'], ['abcdef123456', 'chunk']]);
    expect(f.composition.calls.http.every(({ path }) => !path.includes(f.rootSessionId))).toBe(true);
    expect(f.waits).toEqual(['waiting']);
    await f.answer();
    expect(await pending).toMatchObject({ ok: true, data: { answer: { answered: true, summary: 'Use 5' } } });
  } finally { await f.close(); }
});

it.each(['restart', 'space reconnect'])('recovers a lost wake after %s using durable origin records without the SDK message', async (mode) => {
  const f = await nativeArtifactHostFixture();
  try {
    f.events.enabled = false;
    const pending = f.start();
    await f.wait(pending);
    f.fixture.messages.clear();
    await expect(f.host.nativeArtifacts.read(f.rootSessionId, artifactIdFor(f.fixture.origin)))
      .rejects.toMatchObject({ code: 'BOT_ARTIFACT_NOT_FOUND' });

    switch (mode) {
      case 'restart': await f.restart(); break;
      case 'space reconnect':
        f.host.reconnect('fedcba654321');
        await f.host.nativeArtifacts.flush();
        expect(f.peer.requests).toEqual([]);
        f.host.reconnect('abcdef123456');
        await f.host.nativeArtifacts.flush();
        break;
      default: throw new Error('Unknown recovery trigger');
    }
    await f.host.nativeArtifacts.flush();

    expect((await f.host.nativeArtifacts.read(f.rootSessionId, artifactIdFor(f.fixture.origin))).payload.body.content).toBe(f.content);
    expect(f.peer.requests.map(({ path }) => path.split('/').at(-1))).toEqual(['pull', 'chunk']);
    await f.answer();
    expect(await pending).toMatchObject({ ok: true });
  } finally { await f.close(); }
});

it('rejects foreign Spaces and unadmitted roots or wake IDs without contacting captured transport', async () => {
  const f = await nativeArtifactHostFixture();
  try {
    f.events.enabled = false;
    const pending = f.start();
    await f.wait(pending);
    const auxiliary = await f.fixture.auxiliary();
    const id = artifactIdFor(f.fixture.origin);

    await f.wake('fedcba654321', id);
    await f.wake('abcdef123456', id, auxiliary);
    await f.wake('abcdef123456', id, 'ses_unrecorded');
    await f.wake('abcdef123456', artifactIdFor({ sessionId: f.rootSessionId, callId: 'call_unadmitted' }));
    await f.wake('abcdef123456', 'x'.repeat(20_000));
    await f.wake(null, id);
    await f.host.nativeArtifacts.flush();

    expect(f.peer.requests).toEqual([]);
    await expect(f.host.nativeArtifacts.read(f.rootSessionId, id)).rejects.toMatchObject({ code: 'BOT_ARTIFACT_NOT_FOUND' });
    await f.answer();
    expect(await pending).toMatchObject({ ok: true });
  } finally { await f.close(); }
});

it('keeps legacy startup and tracked capture routing available when an admitted native origin has no bytes', async () => {
  const f = await nativeArtifactHostFixture({ legacy: true });
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  try {
    await f.fixture.authority.admit(f.fixture.origin);
    f.peer.beforeRequest = async () => { entered.resolve(); await release.promise; };
    const restarting = f.restart();
    await entered.promise;
    await expect(restarting).resolves.toBeDefined();
    const recovery = f.host.nativeArtifacts.flush();
    release.resolve();
    await expect(recovery).rejects.toThrow('Native artifact host shutdown could not fully drain');
    await expect(f.host.nativeArtifacts.read(f.rootSessionId, artifactIdFor(f.fixture.origin)))
      .rejects.toMatchObject({ code: 'BOT_ARTIFACT_NOT_FOUND' });
    const executionCapture = createBotArtifactCapture({ dataDir: f.fixture.dataDir,
      resolveSession: f.host.artifacts.bindings.resolve, onCaptured: async () => {} });
    const reference = await executionCapture.capture({
      body: { format: 'html', content: '<p>Earlier calculator result</p>' }, title: 'Earlier result',
    }, { sessionId: f.legacySession, messageId: 'msg_legacy', callId: 'call_legacy', directory: f.fixture.project.path });
    const nativeRequests = f.peer.requests.length;
    expect((await f.host.artifacts.artifacts.list(f.legacyScope)).artifacts).toEqual([]);

    await f.wake(null, reference.id, f.legacySession);
    await f.host.artifacts.flush();

    expect((await f.host.artifacts.artifacts.list(f.legacyScope)).artifacts.map(({ id }) => id)).toEqual([reference.id]);
    expect(f.peer.requests).toHaveLength(nativeRequests);
  } finally { release.resolve(); await f.close(); }
});

it('does no record reads on ordinary streaming deltas and leaves ordinary page answers with the existing child', async () => {
  const f = await nativeArtifactHostFixture();
  try {
    const read = vi.spyOn(fs, 'readFile');
    try {
      for (let count = 0; count < 100; count += 1) {
        await f.host.processPayload({ type: 'message.part.delta', properties: { sessionID: f.rootSessionId } }, { spaceId: 'abcdef123456' });
      }
      expect(read).not.toHaveBeenCalled();
    } finally { read.mockRestore(); }
    const pending = f.start({ ...f.input, artifactFor: undefined });

    await f.wait(pending);
    await f.answer();

    expect(await pending).toMatchObject({ ok: true, data: { answer: { answered: true } } });
    expect(f.peer.requests).toEqual([]);
  } finally { await f.close(); }
});

it('finishes an admitted transfer before stop permits transport teardown while rejecting new work', async () => {
  const f = await nativeArtifactHostFixture();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  try {
    f.peer.beforeRequest = async () => { entered.resolve(); await release.promise; };
    const pending = f.start();
    await f.wait(pending);
    await entered.promise;

    const stopped = f.host.stop().then(() => { f.peer.available = false; });
    await expect(f.host.admitControl({ action: 'session.status', callerSessionId: f.rootSessionId,
      contextSessionId: f.rootSessionId, input: {} })).rejects.toMatchObject({ code: 'BOT_HOST_NOT_READY' });
    release.resolve();
    await stopped;

    const retained = createNativeArtifacts({ dataDir: f.fixture.dataDir, admission: f.fixture.authority.admission });
    expect((await retained.read(f.rootSessionId, artifactIdFor(f.fixture.origin))).payload.body.content).toBe(f.content);
    expect(f.peer.requests.map(({ path }) => path.split('/').at(-1))).toEqual(['pull', 'chunk']);
    await f.answer();
    expect(await pending).toMatchObject({ ok: true });
  } finally { release.resolve(); await f.close(); }
});

it('stops cleanly when an existing legacy Space session is still restoring at shutdown', async () => {
  const f = await nativeArtifactHostFixture();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  try {
    await f.host.stop();
    const root = f.fixture.sessions.get(f.rootSessionId);
    const sessionId = 'ses_restoring_legacy';
    const itemId = 'restoring-legacy';
    f.fixture.sessions.set(sessionId, { ...root, id: sessionId, metadata: { openchamber: { automation: {
      source: 'bot', projectId: 'project', botId: 'calculator', itemId, stage: 'investigation',
    } } } });
    const directory = path.join(f.fixture.dataDir, 'bots', 'isolated-stages');
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, `${digestMutationInput({ projectId: 'project', itemId })}.json`), JSON.stringify({
      version: 1, projectId: 'project', itemId, botId: 'calculator', hostDirectory: f.fixture.project.path,
      state: 'ready', spaceId: 'abcdef123456', directory: root.location.directory,
      sessions: { investigation: { id: sessionId, stage: 'investigation', directory: root.location.directory } },
    }));
    f.fixture.host.manager.verify = async () => { entered.resolve(); await release.promise; return []; };
    const restarting = f.restart();
    const startup = Promise.allSettled([restarting]);
    await entered.promise;

    const stopped = Promise.allSettled([f.host.stop()]);
    release.resolve();

    expect(await startup).toMatchObject([{ status: 'fulfilled' }]);
    expect(await stopped).toMatchObject([{ status: 'fulfilled' }]);
    expect(f.peer.requests).toEqual([]);
  } finally { release.resolve(); await f.close(); }
});
