import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { expect } from 'vitest';
import { artifactIdFor } from './artifacts-contract.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { NATIVE_ARTIFACT_SPACE_ROUTE } from './native-artifacts-space.js';

export const calculatorHtml = ' <title>Calculator result</title><p>2 + 3 = 5</p> ';

// Serialized into the synthetic provider, which requests the actual managed
// renderer. This peer never supplies a capture, admission or retained receipt.
export function calculatorArtifactTool(body, content) {
  const prompt = JSON.stringify(body.messages.filter((message) => message.role === 'user').at(-1)?.content);
  const id = 'call_fixture_calculator';
  if (!prompt.includes('LIVE_BOT_CALCULATOR_ARTIFACT')
    || body.messages.some((message) => message.role === 'tool' && message.tool_call_id === id)) return;
  return { id, type: 'function', function: { name: 'openchamber_render',
    arguments: JSON.stringify({ action: 'render.page', parameters: {
      title: 'Calculator result', html: content, artifactFor: 'result', awaitAnswer: true,
    } }),
  } };
}

export async function proveLiveCalculatorArtifact({ fixture, work, call, receipt, root }) {
  const callId = 'call_fixture_calculator';
  await call('session.send', { sessionId: work.sessionId, prompt: 'LIVE_BOT_CALCULATOR_ARTIFACT' });
  await expect.poll(async () => (await fixture.inside('/api/sessions/status')).pending[work.sessionId]?.pages,
    { timeout: 120_000, interval: 1_000 }).toEqual([{ id: callId, sessionID: work.sessionId, title: 'Calculator result' }]);
  await receipt('calculator-page-wait', await fixture.inside('/api/sessions/status'));
  const source = await fixture.inside(`/api/session/${work.sessionId}/message`);
  await receipt('calculator-running-source', source);
  const message = source.data.find((entry) => entry.type === 'assistant'
    && entry.content.some((part) => part.type === 'tool' && part.id === callId));
  expect(message).toBeDefined();
  const origin = { sessionId: work.sessionId, messageId: message.id, callId };
  const artifactId = artifactIdFor(origin);
  // Retention must complete while the independent page wait is still open.
  await expect.poll(async () => {
    try { return (await fixture.botsHost.nativeArtifacts.read(work.sessionId, artifactId)).payload.body; }
    catch (error) { if (error.code === 'BOT_ARTIFACT_NOT_FOUND') return null; throw error; }
  }, { timeout: 60_000, interval: 1_000 }).toEqual({ format: 'html', content: calculatorHtml });
  const retained = await fixture.botsHost.nativeArtifacts.read(work.sessionId, artifactId);
  const expected = Buffer.from(JSON.stringify({ version: 1,
    body: { format: 'html', content: calculatorHtml }, assets: [] }));
  expect(Buffer.from(retained.bytes)).toEqual(expected);
  expect(retained.manifest).toMatchObject({
    binding: { sessionId: work.sessionId, spaceId: fixture.spaceId, directory: work.directory,
      botId: 'fixture-bot', projectId: 'fixture-project' },
    metadata: { id: artifactId, source: origin, requirement: 'result', interaction: 'awaitAnswer', title: 'Calculator result' },
    payloadBytes: expected.length, payloadDigest: createHash('sha256').update(expected).digest('hex'),
  });
  const admitted = JSON.parse(await fs.readFile(path.join(root, 'bots', 'native-artifact-origins',
    `${digestMutationInput({ sessionId: work.sessionId })}.json`), 'utf8'));
  expect(admitted.origins.map(({ render }) => render.origin)).toEqual([origin]);
  const transfers = fixture.artifactTransfers.filter(({ path: route }) => route.startsWith(NATIVE_ARTIFACT_SPACE_ROUTE));
  expect(transfers.map(({ spaceId, path: route, status }) => [spaceId, route, status])).toEqual([
    [fixture.spaceId, `${NATIVE_ARTIFACT_SPACE_ROUTE}/pull`, 200],
    [fixture.spaceId, `${NATIVE_ARTIFACT_SPACE_ROUTE}/chunk`, 200],
  ]);
  await receipt('calculator-admitted-origin', admitted);
  await fs.writeFile(path.join(root, 'calculator-retained.bin'), retained.bytes);
  await receipt('calculator-retained', { manifest: retained.manifest, payload: retained.payload, transfers });
  expect(fixture.ownerRequests.filter(({ path: route }) => route.includes(work.sessionId)
    || route.includes('/artifacts/'))).toEqual([]);
  await receipt('calculator-owner-peer-requests', fixture.ownerRequests);
  expect((await fixture.inside('/api/sessions/status')).pending[work.sessionId].pages)
    .toEqual([{ id: callId, sessionID: work.sessionId, title: 'Calculator result' }]);
  expect(await fixture.service.answerPage({ sessionId: work.sessionId, callId,
    summary: 'Use 5', data: { selected: 5 } })).toEqual({ answered: true });
  await expect.poll(async () => (await fixture.seen()).flatMap((entry) => entry.messages).find((entry) =>
    entry.role === 'tool' && entry.tool_call_id === callId), { timeout: 60_000, interval: 1_000 })
    .toMatchObject({ content: expect.stringContaining('Use 5') });
  expect(Buffer.from((await fixture.botsHost.nativeArtifacts.read(work.sessionId, artifactId)).bytes)).toEqual(expected);
  await receipt('calculator-settled-inferences', await fixture.seen());
  await receipt('calculator-settled-status', await fixture.inside('/api/sessions/status'));
  expect(fixture.failures).toEqual([]);
  return { artifactId, sourceMessageId: message.id, retained };
}
