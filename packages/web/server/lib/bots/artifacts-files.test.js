import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import supertest from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBotArtifactCapture } from './artifacts-capture.js';
import { createBotArtifacts } from './artifacts-owner.js';
import { registerBotArtifactRoutes } from './artifacts-routes.js';
import { createPageAnswers, createRenderPageAction } from '../openchamber-control/render-page.js';
import { createBotArtifactService } from '../agent-server/bot-artifact-services.js';
import { artifactHash } from './artifacts-contract.js';

let root;
let binding;
let owner;
let capture;
let render;
const context = () => ({ sessionId: binding.sessionId, callId: 'call_file', messageId: 'msg_file', directory: binding.directory });
beforeEach(async () => {
  root = await fs.mkdtemp('/tmp/opencode/bot-artifact-file-');
  binding = { projectId: 'project', botId: 'bot', itemId: 'item', sessionId: 'ses_bot',
    directory: path.join(root, 'checkout'), producer: { role: 'stage', stage: 'fixing' } };
  await fs.mkdir(binding.directory);
  owner = createBotArtifacts({ dataDir: path.join(root, 'owner'), resolveBinding: async () => binding, assertReadScope: async () => {} });
  capture = createBotArtifactCapture({ dataDir: path.join(root, 'execution'), resolveSession: async () => binding,
    onCaptured: async () => {}, publish: (manifest, bytes) => owner.publish(binding, manifest, bytes), now: () => 1234 });
  render = createRenderPageAction({ isEnabled: async () => true, pageAnswers: createPageAnswers(),
    hasUnreadChat: async () => false, artifacts: capture });
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

describe('explicit durable file artifacts', () => {
  it('publishes immutable file bytes with canonical provenance and a requirement after checkout cleanup', async () => {
    const bytes = Buffer.from('# Reproduction\n<script>throw new Error("never execute")</script>\n\0\xff', 'latin1');
    await fs.writeFile(path.join(binding.directory, 'repro.md'), bytes);
    const input = { file: 'repro.md', artifactFor: 'reproduction' };

    const result = await render(input, context());
    await fs.rm(binding.directory, { recursive: true });
    const replay = await render(input, context());
    const reopened = createBotArtifacts({ dataDir: path.join(root, 'owner'), resolveBinding: async () => null,
      assertReadScope: async () => {}, readPage: async () => { throw new Error('Files have no page owner'); } });
    const saved = await reopened.read(binding, result.artifact.id);

    expect(result.artifact).toMatchObject({ title: 'repro.md', kind: 'evidence', requirement: 'reproduction', publication: 'published',
      source: { sessionId: 'ses_bot', callId: 'call_file', messageId: 'msg_file', producer: { role: 'stage', stage: 'fixing' } },
      file: { path: 'repro.md', name: 'repro.md', mediaType: 'application/octet-stream', size: bytes.length } });
    expect(saved.payload).toEqual({ version: 2, file: { ...saved.artifact.file, data: bytes.toString('base64') } });
    expect(saved).not.toHaveProperty('page');
    expect(saved).not.toHaveProperty('pageError');
    expect(replay.artifact).toEqual(result.artifact);
    expect((await reopened.list(binding)).artifacts).toEqual([saved.artifact]);
    expect(await reopened.presented(binding)).toEqual([{ requirement: 'reproduction', title: 'repro.md', createdAt: 1234,
      content: JSON.stringify({ file: saved.artifact.file }) }]);
    await expect(render({ ...input, title: 'Different' }, context())).rejects.toMatchObject({ code: 'BOT_ARTIFACT_CONTENT_CONFLICT' });
  });

  it.each(['repro.md', 'nested/repro.md'])('refuses a symlink at %s with an ordinary in-root file as control', async (file) => {
    await fs.writeFile(path.join(binding.directory, 'allowed.md'), 'allowed');
    await fs.mkdir(path.join(root, 'outside'));
    await fs.writeFile(path.join(root, 'outside', 'repro.md'), 'outside');
    if (file.includes('/')) await fs.symlink(path.join(root, 'outside'), path.join(binding.directory, 'nested'), 'dir');
    else await fs.symlink(path.join(root, 'outside', 'repro.md'), path.join(binding.directory, file));

    const allowed = await render({ file: 'allowed.md' }, context());
    await expect(render({ file }, { ...context(), callId: 'call_refused' })).rejects.toMatchObject({ code: 'BOT_ARTIFACT_FILE_REFUSED' });

    expect((await owner.list(binding)).artifacts.map((artifact) => artifact.id)).toEqual([allowed.artifact.id]);
  });

  it.each(['../outside.md', '/etc/passwd', 'nested/../../outside.md', 'nested\\file.md', 'file:///etc/passwd', './repro.md', 'a//b', 'bad\nname'])('refuses noncanonical file selection %j', async (file) => {
    await expect(render({ file }, context())).rejects.toThrow();
    expect((await owner.list(binding)).artifacts).toEqual([]);
  });

  it('refuses a replaced canonical work root without broadening producer authority', async () => {
    await fs.mkdir(path.join(root, 'outside'));
    await fs.writeFile(path.join(root, 'outside', 'repro.md'), 'outside');
    await fs.rmdir(binding.directory);
    await fs.symlink(path.join(root, 'outside'), binding.directory, 'dir');

    await expect(render({ file: 'repro.md' }, context())).rejects.toMatchObject({ code: 'BOT_ARTIFACT_FILE_REFUSED' });

    expect((await owner.list(binding)).artifacts).toEqual([]);
  });

  it.each(['missing', 'directory', 'hardlink', 'oversized'])('refuses a %s source without creating a catalog entry', async (kind) => {
    const file = path.join(binding.directory, 'repro.md');
    switch (kind) {
      case 'missing': break;
      case 'directory': await fs.mkdir(file); break;
      case 'hardlink': await fs.writeFile(path.join(root, 'outside.md'), 'outside'); await fs.link(path.join(root, 'outside.md'), file); break;
      case 'oversized': await fs.writeFile(file, Buffer.alloc(10 * 1024 * 1024 + 1)); break;
      default: throw new Error('Unknown fixture');
    }
    await expect(render({ file: 'repro.md' }, context())).rejects.toMatchObject({ code: kind === 'oversized' ? 'BOT_ARTIFACT_FILE_TOO_LARGE' : 'BOT_ARTIFACT_FILE_REFUSED' });
    expect((await owner.list(binding)).artifacts).toEqual([]);
  });

  it('accepts an empty regular file', async () => {
    await fs.writeFile(path.join(binding.directory, 'empty.txt'), '');

    const result = await render({ file: 'empty.txt' }, context());

    expect((await owner.read(binding, result.artifact.id)).payload.file).toMatchObject({ size: 0, data: '' });
  });

  it.each([{ html: '<p>mixed</p>' }, { ui: 'root = Text("mixed")' }, { awaitAnswer: true }, { answerLater: true }, { share: {} }])('refuses a file mixed with page behavior %j', async (extra) => {
    await fs.writeFile(path.join(binding.directory, 'repro.md'), 'proof');

    await expect(render({ file: 'repro.md', ...extra }, context())).rejects.toThrow();

    expect((await owner.list(binding)).artifacts).toEqual([]);
  });

  it.each(['session', 'call', 'message', 'directory', 'nonbot'])('requires authenticated %s provenance before reading a file', async (missing) => {
    await fs.writeFile(path.join(binding.directory, 'repro.md'), 'proof');
    const given = context();
    switch (missing) {
      case 'session': delete given.sessionId; break;
      case 'call': delete given.callId; break;
      case 'message': delete given.messageId; break;
      case 'directory': given.directory = path.join(root, 'outside'); break;
      case 'nonbot':
        capture = createBotArtifactCapture({ dataDir: root, resolveSession: async () => null, onCaptured: async () => {} });
        render = createRenderPageAction({ isEnabled: async () => true, pageAnswers: createPageAnswers(), hasUnreadChat: async () => false, artifacts: capture });
        break;
      default: throw new Error('Unknown fixture');
    }
    await expect(render({ file: 'repro.md' }, given)).rejects.toThrow();
    expect((await owner.list(binding)).artifacts).toEqual([]);
  });

  it('serves files as authenticated bounded JSON bytes with no raw path or executable response', async () => {
    await fs.writeFile(path.join(binding.directory, 'proof.html'), '<script>globalThis.executed = true</script>');
    const result = await render({ file: 'proof.html' }, context());
    const app = express();
    app.use((req, res, next) => req.get('authorization') === 'Bearer owner' ? next() : res.sendStatus(401));
    registerBotArtifactRoutes(app, { artifacts: owner });
    const request = supertest(app);
    const url = `/api/projects/project/bots/items/item/artifacts/${result.artifact.id}`;

    await request.get(url).expect(401);
    const response = await request.get(url).set('authorization', 'Bearer owner').expect(200);

    expect(response.headers['content-type']).toMatch(/^application\/json/);
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(Buffer.from(response.body.payload.file.data, 'base64').toString()).toBe('<script>globalThis.executed = true</script>');
    await request.get(`${url}?path=/etc/passwd`).set('authorization', 'Bearer owner').expect(400);
  });

  it.each(['size', 'digest', 'metadata', 'base64', 'selection', 'message', 'interaction'])('refuses a producer file with changed %s even when its outer payload digest matches', async (change) => {
    await fs.writeFile(path.join(binding.directory, 'repro.md'), 'proof');
    const separated = createBotArtifactCapture({ dataDir: path.join(root, 'separated'), resolveSession: async () => binding, onCaptured: async () => {} });
    const reference = await separated.capture({ file: 'repro.md', title: 'File' }, context());
    const manifest = (await separated.list(binding)).entries[0];
    const chunk = await separated.chunk(binding, { ...context(), id: reference.id, offset: 0 });
    const payload = JSON.parse(Buffer.from(chunk.data, 'base64').toString('utf8'));
    switch (change) {
      case 'size': payload.file.size += 1; manifest.metadata.file.size += 1; break;
      case 'digest': payload.file.sha256 = '0'.repeat(64); manifest.metadata.file.sha256 = '0'.repeat(64); break;
      case 'metadata': manifest.metadata.file.sha256 = '0'.repeat(64); break;
      case 'base64': payload.file.data = 'cHJvb2Z='; break;
      case 'selection': payload.file.path = 'other.md'; payload.file.name = 'other.md'; manifest.metadata.file.path = 'other.md'; manifest.metadata.file.name = 'other.md'; break;
      case 'message': delete manifest.metadata.source.messageId; break;
      case 'interaction': manifest.metadata.interaction = 'awaitAnswer'; break;
      default: throw new Error('Unknown fixture');
    }
    const bytes = Buffer.from(JSON.stringify(payload));
    manifest.payloadDigest = artifactHash(bytes);
    manifest.payloadBytes = bytes.length;

    await expect(owner.publish(binding, manifest, bytes)).rejects.toMatchObject({
      code: change === 'interaction' ? 'BOT_ARTIFACT_WORKER_READONLY' : 'BOT_ARTIFACT_FILE_INVALID',
    });

    expect((await owner.list(binding)).artifacts).toEqual([]);
  });

  it('retains an earlier artifact when a later file transfer is interrupted and resumes the immutable snapshot', async () => {
    let createdAt = 0;
    const separated = createBotArtifactCapture({ dataDir: path.join(root, 'separated'), resolveSession: async () => binding, onCaptured: async () => {}, now: () => ++createdAt });
    const first = await separated.capture({ body: { format: 'ui', content: 'root = Text("Page")' }, title: 'Page' }, context());
    await fs.writeFile(path.join(binding.directory, 'repro.md'), Buffer.alloc(300_000, 42));
    const second = await separated.capture({ file: 'repro.md', title: 'File', artifactFor: 'reproduction' }, { ...context(), callId: 'call_second' });
    const service = createBotArtifactService({ capture: separated, resolveBinding: async () => binding });
    const broken = { pull: service.pull, chunk: (input) => {
      if (input.id === second.id && input.offset > 0) throw new Error('interrupted');
      return service.chunk(input);
    } };
    await fs.rm(binding.directory, { recursive: true });

    await expect(owner.collect(binding, broken)).rejects.toThrow('interrupted');
    expect((await owner.list(binding)).artifacts.map((artifact) => artifact.id)).toEqual([first.id]);
    await owner.collect(binding, service);
    await fs.rm(path.join(root, 'separated'), { recursive: true });

    expect(Buffer.from((await owner.read(binding, second.id)).payload.file.data, 'base64')).toEqual(Buffer.alloc(300_000, 42));
  });
});
