import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { z } from 'zod';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { createAgentToolRuntime } from '../agent-tool/runtime.js';
import type { AgentToolDependencies } from '../agent-tool/runtime.js';
import { createPageControl } from '../openchamber-control/page-control.js';
import { createNativeArtifactCapture } from './native-artifacts-capture.js';
import { createNativeArtifacts } from './native-artifacts.js';
import { createNativeArtifactOriginAuthority } from './native-artifacts-authority.js';
import { collectNativeArtifact, createNativeArtifactService, createNativeArtifactTransport } from './native-artifacts-transport.js';
import { nativeAuthorityFixture } from './native-artifacts-authority.test-support.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const f = await nativeAuthorityFixture();
  roots.push(f.root);
  return f;
}
const catalogPath = (dataDir: string, sessionId: string) =>
  path.join(dataDir, 'bots', 'native-artifact-origins', `${digestMutationInput({ sessionId })}.json`);

it.each(['answer', 'notification-failure'] as const)('uses actual work/placement admission through SDK render, capture and collection after %s', async (mode: 'answer' | 'notification-failure') => {
  const f = await fixture();
  const createdSession = f.sessions.get(f.origin.sessionId);
  if (!createdSession) throw new Error('The created session is missing');
  delete createdSession.metadata;
  const render = await f.authority.admit(f.origin);
  const work = await f.work.read(f.origin.sessionId);
  expect(render.binding).toMatchObject({ sessionId: work?.sessionId, botId: work?.botId,
    directory: work?.directory, spaceId: work?.space?.spaceId, source: { kind: 'native-bot-checkout' } });
  const waiting = Promise.withResolvers<void>();
  const capture = createNativeArtifactCapture({
    dataDir: path.join(f.root, 'execution-data'), admission: f.authority.admission,
    execution: { spaceId: render.binding.spaceId, directory: render.binding.directory },
    onCaptured: async () => { if (mode === 'notification-failure') throw new Error('Notification unavailable'); },
  });
  const pages = createPageControl({ getClient: f.getClient, isEnabled: async () => true, nativeArtifacts: capture,
    onPageWaitChange: (change) => { if (change.type === 'waiting') waiting.resolve(); } });
  const executeAction: NonNullable<AgentToolDependencies['executeAction']> = async (action, input, directory, options) => {
    if (action !== 'render.page') throw new Error('Only calculator render is enabled');
    return pages.render(input ?? {}, directory, { ...options, nativeBot: true });
  };
  const managed = createAgentToolRuntime({ crypto, fsPromises: fs, path, instanceDir: path.join(f.root, 'execution-data'),
    getActivePort: () => null, executeAction, resolveSessionDirectory: async () => render.binding.directory });
  const pending = managed.execute({ tool: 'openchamber_render', input: f.input,
    sessionID: f.origin.sessionId, messageID: f.origin.messageId, callID: f.origin.callId });
  switch (mode) {
    case 'answer':
      await waiting.promise;
      await pages.answerPage({ sessionId: f.origin.sessionId, callId: f.origin.callId, summary: 'Use 5', data: { selected: 5 } });
      expect(await pending).toMatchObject({ ok: true, data: { answer: { answered: true, summary: 'Use 5' } } });
      break;
    case 'notification-failure':
      expect(await pending).toMatchObject({ ok: false });
      break;
    default: mode satisfies never;
  }
  f.messages.delete(f.origin.messageId);
  const restored = f.build();
  const owner = createNativeArtifacts({ dataDir: f.dataDir, admission: restored.admission });
  const scope = { binding: render.binding, origin: render.origin };
  const service = createNativeArtifactService({ scope, capture, admission: restored.admission, assertAuthenticated: async () => {} });
  const transport = createNativeArtifactTransport({ request: service.request });

  const attached = await collectNativeArtifact({ scope, transport, admission: restored.admission, artifacts: owner });

  expect((await owner.read(f.origin.sessionId, attached.id)).payload.body).toEqual({ format: 'html', content: ' <p>2 + 3 = 5</p> ' });
  expect((await owner.presented(f.origin.sessionId)).map((entry) => entry.id)).toEqual([attached.id]);
  expect(await restored.admit(f.origin)).toEqual(render);
  await expect(fs.access(path.join(f.dataDir, 'bots', 'native-work-correction'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('binds an exact origin once and reconstructs it without relabeling changed SDK input', async () => {
  const f = await fixture();
  const [first, concurrent] = await Promise.all([f.authority.admit(f.origin), f.authority.admit(f.origin)]);
  const file = catalogPath(f.dataDir, f.origin.sessionId);
  const before = await fs.readFile(file);
  const reads = f.sdkReads.length;
  const storedMessage = f.messages.get(f.origin.messageId);
  if (!storedMessage) throw new Error('The origin message is missing');
  f.messages.set(f.origin.messageId, { ...storedMessage, content: [] });

  expect(await f.build().admit(f.origin)).toEqual(first);
  expect(concurrent).toEqual(first);
  expect(f.sdkReads).toHaveLength(reads);
  expect(await fs.readFile(file)).toEqual(before);
  expect(z.object({ origins: z.array(z.unknown()) }).parse(JSON.parse(before.toString())).origins).toHaveLength(1);
});

it('requires a host-confirmed origin receipt before execution-side source admission', async () => {
  const f = await fixture();

  await expect(f.authority.admission.readVerifiedRender(f.origin)).rejects.toMatchObject({ code: 'BOT_NATIVE_ARTIFACT_ORIGIN_REQUIRED' });

  expect(f.sdkReads).toEqual([]);
  await expect(fs.access(catalogPath(f.dataDir, f.origin.sessionId))).rejects.toMatchObject({ code: 'ENOENT' });
});

it.each(['read', 'revoked', 'disabled', 'requirement'] as const)('rechecks current %s configuration without rewriting admitted evidence', async (condition: 'read' | 'revoked' | 'disabled' | 'requirement') => {
  const f = await fixture();
  await f.authority.admit(f.origin);
  const before = await fs.readFile(catalogPath(f.dataDir, f.origin.sessionId));
  const config = await f.config.readDefinitions(['project']);
  await f.config.saveDefinitions(config.definitions.map((bot) => {
    switch (condition) {
      case 'read': return { ...bot, projects: { project: 'read' as const } };
      case 'revoked': return { ...bot, projects: {} };
      case 'disabled': return { ...bot, enabled: false };
      case 'requirement': return { ...bot, artifacts: [] };
      default: condition satisfies never; throw new Error('Unknown configuration');
    }
  }), config.revision);

  await expect(f.build().admission.readVerifiedRender(f.origin)).rejects.toMatchObject({
    code: condition === 'requirement' ? 'BOT_ARTIFACT_REQUIREMENT_INVALID' : 'BOT_PROJECT_ACCESS_REQUIRED',
  });

  expect(await fs.readFile(catalogPath(f.dataDir, f.origin.sessionId))).toEqual(before);
});

it('refuses changed private placement scope instead of assigning a new round to the same root', async () => {
  const f = await fixture();
  const admitted = await f.authority.admit(f.origin);
  const file = path.join(f.dataDir, 'bots', 'work-space-placement', `${digestMutationInput({ rootSessionId: f.origin.sessionId })}.json`);
  const before = await fs.readFile(file);
  const placement = z.record(z.string(), z.json()).parse(JSON.parse(before.toString()));
  await fs.writeFile(file, JSON.stringify({ ...placement, sourceDirectory: path.join(f.root, 'replacement-checkout') }));

  await expect(f.build().admit(f.origin)).rejects.toMatchObject({ code: 'BOT_NATIVE_ARTIFACT_SCOPE_CHANGED' });
  await expect(f.authority.admit({ ...f.origin, callId: 'another_call' })).rejects.toMatchObject({ code: 'BOT_NATIVE_ARTIFACT_SCOPE_CHANGED' });
  await expect(f.authority.admission.withCurrent(f.origin.sessionId, async (current) => current.binding))
    .rejects.toMatchObject({ code: 'BOT_NATIVE_ARTIFACT_SCOPE_CHANGED' });

  await fs.writeFile(file, before);
  expect(await f.build().admit(f.origin)).toEqual(admitted);
});

it.each(['directory', 'parent', 'archived'] as const)('checks the canonical SDK root %s before persisting an origin', async (condition: 'directory' | 'parent' | 'archived') => {
  const f = await fixture();
  const session = f.sessions.get(f.origin.sessionId);
  if (!session) throw new Error('The created session is missing');
  switch (condition) {
    case 'directory': session.location.directory = '/spaces/abcdef123456/other'; break;
    case 'parent': session.parentID = 'another_session'; break;
    case 'archived': session.time.archived = 123; break;
    default: condition satisfies never;
  }

  await expect(f.authority.admit(f.origin)).rejects.toMatchObject({ code: 'BOT_ARTIFACT_BINDING_MISMATCH' });

  expect(f.sdkReads).toEqual([`/api/session/${f.origin.sessionId}`]);
  await expect(fs.access(catalogPath(f.dataDir, f.origin.sessionId))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('uses actual private role admission to refuse an auxiliary before reading a native source', async () => {
  const f = await fixture();
  const sessionId = await f.auxiliary();
  f.sdkReads.splice(0);
  const authority = createNativeArtifactOriginAuthority({ dataDir: f.dataDir, sessionId, work: f.work, placement: f.placement, readBot: f.readBot });

  await expect(authority.admit({ ...f.origin, sessionId })).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });

  expect(f.sdkReads).toEqual([]);
  await expect(fs.access(catalogPath(f.dataDir, sessionId))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('leaves an unavailable exact SDK origin unbound', async () => {
  const f = await fixture();
  f.messages.delete(f.origin.messageId);

  await expect(f.authority.admit(f.origin)).rejects.toThrow();

  await expect(fs.access(catalogPath(f.dataDir, f.origin.sessionId))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('refuses changed persisted origin identity without rewriting or reassigning its source evidence', async () => {
  const f = await fixture();
  await f.authority.admit(f.origin);
  const file = catalogPath(f.dataDir, f.origin.sessionId);
  const catalog = z.object({ origins: z.array(z.object({
    render: z.object({ origin: z.object({ callId: z.string() }).passthrough() }).passthrough(),
  }).passthrough()) }).passthrough().parse(JSON.parse((await fs.readFile(file)).toString()));
  const [record] = catalog.origins;
  if (!record) throw new Error('The admitted origin is missing');
  record.render.origin.callId = 'another_call';
  const changed = Buffer.from(JSON.stringify(catalog));
  await fs.writeFile(file, changed);
  const reads = f.sdkReads.length;

  await expect(f.build().admit({ ...f.origin, callId: 'another_call' })).rejects.toThrow();

  expect((await fs.readFile(file)).equals(changed)).toBe(true);
  expect(f.sdkReads).toHaveLength(reads);
});
