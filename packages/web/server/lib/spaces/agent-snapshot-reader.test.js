import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, expect, it } from 'vitest';
import { cleanupTransfers, transferFixture } from '../agent-server/space-transfer.fixture.js';
import { createAgentSnapshotReader } from './agent-code-transfer.js';
import { readBoundedBody } from '../agent-server/agent-upstream.js';
import { checkoutMutation } from '../agent-server/bot-service-native-checkout.test-support.js';

afterEach(cleanupTransfers);

it('reads the existing native snapshot over authenticated HTTP without a mirror or checkout changes', async () => {
  const f = await transferFixture({ nativeCheckout: true });
  const arrived = await f.codeIn.bringCodeIn({ ...f.input, mode: 'clean' });
  const before = f.host.sh(f.repo, ['for-each-ref', '--format=%(refname) %(objectname)']);
  const readSnapshot = createAgentSnapshotReader(f.dependencies);

  const metadata = await readSnapshot(f.input);

  expect(metadata).toMatchObject({ source: f.source, directory: f.repo, start: arrived.start,
    ref: `refs/openchamber/spaces/${f.input.spaceId}/start` });
  expect(f.host.sh(f.repo, ['for-each-ref', '--format=%(refname) %(objectname)'])).toBe(before);
  expect(fs.readdirSync(path.join(f.dependencies.dataDir, 'spaces/transfers'))).toEqual([]);
});

it.each(['absent', 'lost'])('refuses an %s native sidecar without creating a snapshot', async (state) => {
  const f = await transferFixture({ nativeCheckout: true });
  const sidecar = path.join(f.dataDir, 'space-transfer', `${f.input.spaceId}.json`);
  if (state === 'lost') {
    await f.codeIn.bringCodeIn({ ...f.input, mode: 'clean' });
    fs.renameSync(sidecar, `${sidecar}.retained`);
  }
  const before = f.g(['for-each-ref', '--format=%(refname) %(objectname)']);

  await expect(createAgentSnapshotReader(f.dependencies)(f.input)).rejects.toMatchObject({ code: 'agent_snapshot_missing' });

  expect(fs.existsSync(sidecar)).toBe(false);
  expect(f.g(['for-each-ref', '--format=%(refname) %(objectname)'])).toBe(before);
});

it('freezes the source before awaiting the authenticated snapshot response', async () => {
  const f = await transferFixture({ nativeCheckout: true });
  const arrived = await f.codeIn.bringCodeIn({ ...f.input, mode: 'clean' });
  const source = structuredClone(f.source);
  const upstream = { request: async (request) => {
    const response = await f.upstream.request(request);
    f.input.source.sessionId = 'ses_changed';
    return response;
  } };

  expect(await createAgentSnapshotReader({ ...f.dependencies, upstream })(f.input))
    .toMatchObject({ source, start: arrived.start });
});

it('the missing-sidecar refusal turns red if the reader creates a snapshot and passes with the read operation', async () => {
  const first = await transferFixture({ nativeCheckout: true });
  const probe = (factory, f) => expect(factory(f.dependencies)({ ...f.input, mode: 'clean' }))
    .rejects.toMatchObject({ code: 'agent_snapshot_missing' });
  await probe(createAgentSnapshotReader, first);
  const mutant = await checkoutMutation(first.host.root, { module: '../spaces/agent-code-transfer.ts',
    from: '}), false);', to: '}), true);' });
  const changed = await transferFixture({ nativeCheckout: true });

  await expect(probe(mutant.createAgentSnapshotReader, changed)).rejects.toMatchObject({ name: 'AssertionError' });
  expect(fs.existsSync(path.join(changed.dataDir, 'space-transfer', `${changed.input.spaceId}.json`))).toBe(true);
  await probe(createAgentSnapshotReader, await transferFixture({ nativeCheckout: true }));
});

it.each(['source', 'directory', 'space'])('refuses exact %s metadata mismatch on the read-only response', async (field) => {
  const f = await transferFixture({ nativeCheckout: true });
  await f.codeIn.bringCodeIn({ ...f.input, mode: 'clean' });
  const upstream = { request: async (request) => {
    const response = await f.upstream.request(request);
    const metadata = JSON.parse(await readBoundedBody(response, f.caps.metadataBytes));
    const changed = field === 'source' ? { ...metadata, source: { ...metadata.source, sessionId: 'ses_other' } }
      : field === 'directory' ? { ...metadata, directory: f.projectDirectory, repository: f.projectDirectory, prefix: '' }
        : { ...metadata, ref: 'refs/openchamber/spaces/111111111111/start' };
    return Object.assign(Readable.from([Buffer.from(JSON.stringify(changed))]), { statusCode: response.statusCode });
  } };

  await expect(createAgentSnapshotReader({ ...f.dependencies, upstream })(f.input)).rejects.toMatchObject({
    code: field === 'space' ? 'agent_metadata_invalid' : 'agent_source_mismatch',
  });
});
