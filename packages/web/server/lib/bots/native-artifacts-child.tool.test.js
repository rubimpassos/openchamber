import { expect, it } from 'vitest';
import { createNativeArtifacts } from './native-artifacts.js';
import { managedHarness } from './native-artifacts-child.tool.test-support.js';

it.each(['html', 'ui'])('captures managed %s bytes through the host inbox while the same page waits for its answer', async (format) => {
  const h = await managedHarness(format);
  const pending = h.start();
  await h.wait(pending);
  const manifest = await h.manifest();
  const bytes = await h.child.nativeArtifacts.chunk(manifest, 0);
  expect(JSON.parse(bytes.toString())).toEqual({ version: 1, body: { format, content: h.content }, assets: [] });
  expect(manifest.metadata).toMatchObject({ source: h.fixture.origin, title: 'Calculator result', createdAt: 100,
    requirement: 'result', interaction: 'awaitAnswer', kind: 'evidence' });
  const owner = createNativeArtifacts({ dataDir: h.fixture.dataDir, admission: h.fixture.authority.admission });
  expect(await owner.presented(h.rootSessionId)).toEqual([]);
  expect(h.waits).toEqual(['waiting']);
  await h.answer();
  expect(await pending).toMatchObject({ ok: true, data: { answer: { answered: true, summary: 'Use 5', data: { selected: 5 } },
    artifact: { id: manifest.metadata.id, publication: 'captured', source: h.fixture.origin } } });
  expect(h.waits).toEqual(['waiting', 'settled']);

  h.fixture.messages.delete(h.fixture.origin.messageId);
  h.pageState.waiting = Promise.withResolvers();
  const replay = h.start();
  await h.wait(replay);
  expect(await h.manifest()).toEqual(manifest);
  expect(await h.child.nativeArtifacts.chunk(manifest, 0)).toEqual(bytes);
  expect(h.state.settleAttempts).toBe(1);
  await h.answer();
  expect(await replay).toMatchObject({ ok: true, data: { artifact: { publication: 'captured' } } });
});

it('keeps an ordinary native page outside the origin inbox and capture store', async () => {
  const h = await managedHarness();
  h.state.autoPull = false;
  const { artifactFor: _requirement, ...plain } = h.input;
  const pending = h.start(plain);
  await h.wait(pending);
  expect(h.state.metadata).toEqual([]);
  expect(h.state.settleAttempts).toBe(0);
  await h.answer();
  const result = await pending;
  expect(result).toMatchObject({ ok: true, data: { answer: { answered: true, summary: 'Use 5' } } });
  expect(result.data.artifact).toBeUndefined();
});

it('refuses required native capture when only the legacy capture backend is mounted', async () => {
  const h = await managedHarness('html', false);

  await h.assertUncaptured(h.start());
  expect(h.state.metadata).toEqual([]);
});

it.each(['digest', 'origin', 'id', 'requirement', 'malformed'])('refuses a %s receipt before capture or a page wait', async (change) => {
  const h = await managedHarness();
  h.state.transformSettlement = (body) => {
    const settlement = JSON.parse(body);
    const receipt = settlement.reply.result;
    switch (change) {
      case 'digest': receipt.inputDigest = '0'.repeat(64); break;
      case 'origin': receipt.metadata.source.messageId = 'msg_other'; break;
      case 'id': receipt.metadata.id = `artifact_${'0'.repeat(64)}`; break;
      case 'requirement': receipt.metadata.requirement = 'other'; break;
      case 'malformed': settlement.reply.result = { binding: receipt.binding }; break;
      default: throw new Error('Unknown controlled receipt change');
    }
    return JSON.stringify(settlement);
  };

  await h.assertUncaptured(h.start());
});

it('refuses a managed body that differs from the actual SDK input the host admitted', async () => {
  const h = await managedHarness();

  await h.assertUncaptured(h.start({ ...h.input, html: '<p>2 + 3 = 6</p>' }));
});

it.each(['directory', 'archived', 'parent'])('refuses changed current execution %s after host admission', async (change) => {
  const h = await managedHarness();
  h.state.transformSettlement = (body) => {
    const session = h.fixture.sessions.get(h.rootSessionId);
    switch (change) {
      case 'directory': session.location.directory = '/spaces/abcdef123456/other'; break;
      case 'archived': session.time.archived = 200; break;
      case 'parent': session.parentID = 'ses_parent'; break;
      default: throw new Error('Unknown controlled execution change');
    }
    return body;
  };

  await h.assertUncaptured(h.start());
});

it.each(['abort', 'stop'])('drains a managed capture during %s without claiming bytes and preserves durable origin recovery', async (ending) => {
  const h = await managedHarness();
  h.state.autoPull = false;
  const controller = new AbortController();
  const pending = h.start(h.input, controller.signal);
  await h.state.woke.promise;
  switch (ending) {
    case 'abort': controller.abort(); break;
    case 'stop': await h.child.stop(); break;
    default: throw new Error('Unknown controlled capture ending');
  }
  await h.assertUncaptured(pending);
  await h.pull();
  expect(h.state.settleAttempts).toBe(1);
  switch (ending) {
    case 'abort': {
      const retry = h.start();
      await h.wait(retry);
      await h.answer();
      expect(await retry).toMatchObject({ ok: true, data: { artifact: { publication: 'captured' } } });
      break;
    }
    case 'stop': await h.assertUncaptured(h.start()); break;
    default: throw new Error('Unknown controlled capture ending');
  }
});

it('drains an already-written capture notification on stop without returning a capture reference', async () => {
  const h = await managedHarness();
  const written = Promise.withResolvers();
  const finishNotification = Promise.withResolvers();
  h.state.afterCaptured = async () => { written.resolve(); await finishNotification.promise; };
  const pending = h.start();
  await written.promise;
  const order = [];
  const stopping = h.child.stop().then(() => order.push('stopped'));
  try {
    await new Promise(setImmediate);
    expect(order).toEqual([]);
    finishNotification.resolve();
    await stopping;
    const result = await pending;
    expect(result).toMatchObject({ ok: false });
    expect(result.data).toBeUndefined();
    expect(h.waits).toEqual([]);
    expect((await h.manifest()).metadata.source).toEqual(h.fixture.origin);
    expect(order).toEqual(['stopped']);
  } finally { finishNotification.resolve(); await stopping; }
});
