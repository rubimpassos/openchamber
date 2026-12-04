// Positive integration only. Packs the current child and runs real OpenCode in
// a managed Space. No user providers, accounts or protection probes are used.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLiveWorkFixture } from './work-sessions.docker.live.test-support.js';
import { createNativeCheckoutOwner } from './production-worktree-owner.js';
import { botGit } from './production-git.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { calculatorFix, calculatorRegression, readLiveSpaceState, readLiveProofObservations } from './work-sessions.docker.live.checkpoint.test-support.js';
import { proveLiveCalculatorArtifact } from './work-sessions.docker.live.artifact.test-support.js';

const ENABLED = process.env.OPENCHAMBER_TEST_DOCKER_BOT_WORK === '1';
const TIMEOUT = 25 * 60_000;

describe.skipIf(!ENABLED)('native Bot work: Docker with locally packed child (live)', () => {
  const cleanups = [];
  let fixture;
  let root;
  let main;
  let work;
  const call = (action, input) => fixture.service.execute(action, input, main.directory,
    { contextSessionId: main.sessionId, callerSessionId: main.sessionId });
  const receipt = async (name, value) => fs.writeFile(`${root}/${name}.json`, JSON.stringify(value, null, 2));
  const messages = () => call('session.messages', { sessionId: work.sessionId });
  const turn = async (marker) => {
    await call('session.send', { sessionId: work.sessionId, prompt: `LIVE_BOT_${marker}` });
    const id = `call_fixture_${marker.toLowerCase()}`;
    await expect.poll(async () => (await fixture.seen()).flatMap((entry) => entry.messages).find((message) =>
      message.role === 'tool' && message.tool_call_id === id), { timeout: 120_000, interval: 1_000 }).toBeDefined();
    const inferences = await fixture.seen();
    await receipt(marker.toLowerCase(), inferences);
    return inferences.flatMap((entry) => entry.messages).find((message) =>
      message.role === 'tool' && message.tool_call_id === id).content;
  };

  beforeAll(async () => {
    root = await fs.mkdtemp('/tmp/opencode/bot-native-live-');
    process.stderr.write(`[bot work live] evidence: ${root}\n`);
    fixture = await createLiveWorkFixture(root, cleanups);
    ({ session: main } = await fixture.chats.ensureMain('fixture-bot'));
  }, TIMEOUT);

  afterAll(async () => {
    const failures = [];
    if (fixture) {
      try { await receipt('final-inferences', await fixture.seen()); }
      catch (error) { failures.push(error); }
    }
    for (const close of cleanups.reverse()) {
      try { await close(); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, 'Disposable Bot fixture cleanup failed');
  }, 120_000);

  it('delivers the first inference from the captured native work root through its explicit grant', async () => {
    work = await call('session.create', {
      projectId: 'fixture-project', title: 'Synthetic native work', prompt: 'LIVE_BOT_FIRST_INFERENCE',
    });
    await receipt('work', work);
    const binding = await fixture.chats.work.read(work.sessionId);
    expect(binding).toMatchObject({ role: 'work', directory: work.directory,
      space: { spaceId: fixture.spaceId, rootSessionId: work.sessionId, hostDirectory: fixture.project } });
    expect(work.directory).toMatch(new RegExp(`^/spaces/${fixture.spaceId}/`));
    await expect.poll(async () => (await fixture.seen()).find((entry) => JSON.stringify(entry.messages).includes('LIVE_BOT_FIRST_INFERENCE')), {
      timeout: 120_000, interval: 1_000,
    }).toMatchObject({ model: 'fixture-model', path: '/v1/chat/completions', authorization: fixture.authorizationHash });
    await expect.poll(async () => (await messages()).messages.filter((message) => message.role === 'assistant').map((message) => message.text),
      { timeout: 30_000 }).toEqual(['LIVE_BOT_INFERENCE_OK']);
    await receipt('first-inference', await fixture.seen());
    await receipt('first-messages', await messages());
    await receipt('binding', binding);
  }, TIMEOUT);

  it('answers a real native page wait through the placed child and returns the answer to OpenCode', async () => {
    await call('session.send', { sessionId: work.sessionId, prompt: 'LIVE_BOT_PAGE' });
    await expect.poll(async () => (await fixture.inside('/api/sessions/status')).pending[work.sessionId]?.pages,
      { timeout: 60_000, interval: 500 }).toEqual([{ id: 'call_fixture_page', sessionID: work.sessionId, title: 'Synthetic choice' }]);
    await receipt('page-wait', await fixture.inside('/api/sessions/status'));
    expect(await fixture.service.answerPage({
      sessionId: work.sessionId, callId: 'call_fixture_page', summary: 'Approved synthetic label', data: { label: 'approved' },
    })).toEqual({ answered: true });
    await expect.poll(async () => (await fixture.seen()).some((entry) => entry.messages.some((message) =>
      message.role === 'tool' && message.tool_call_id === 'call_fixture_page'
        && JSON.stringify(message.content).includes('Approved synthetic label'))),
    { timeout: 60_000, interval: 500 }).toBe(true);
    await receipt('page-answer-inference', await fixture.seen());
  }, 180_000);

  it('creates an ownWork auxiliary through the child inbox and delivers its real answer to the placed root', async () => {
    await call('session.send', { sessionId: work.sessionId, prompt: 'LIVE_BOT_AUXILIARY' });
    await expect.poll(async () => {
      const backend = await fixture.chats.work.dispatchBackend(work.sessionId);
      const page = await backend.readMessages(work.sessionId, { limit: 50, order: 'desc' });
      return page.data.find((message) => message.type === 'synthetic'
        && message.metadata?.source === 'openchamber-session' && message.text?.includes('LIVE_BOT_CHILD_OK'));
    }, { timeout: 120_000, interval: 1_000 }).toMatchObject({
      metadata: { source: 'openchamber-session', state: 'completed' },
    });
    const page = await fixture.inside(`/api/session/${work.sessionId}/message`);
    await receipt('auxiliary-result', page);
    const delivery = page.data.find((message) => message.type === 'synthetic'
      && message.metadata?.source === 'openchamber-session' && message.text?.includes('LIVE_BOT_CHILD_OK'));
    const child = await fixture.chats.work.read(delivery.metadata.sessionID);
    expect(child).toMatchObject({ role: 'auxiliary', parentSessionId: work.sessionId,
      directory: work.directory, space: { spaceId: fixture.spaceId, rootSessionId: work.sessionId } });
    await receipt('auxiliary-binding', child);
    await receipt('journey-inferences', await fixture.seen());
    expect(fixture.failures).toEqual([]);
  }, 180_000);

  it('edits the pr root in its verified private checkout Space and exports the exact association without changing primary work', async () => {
    const source = { kind: 'native-bot-checkout', projectDirectory: fixture.project,
      projectId: 'fixture-project', botId: 'fixture-bot', sessionId: work.sessionId };
    const checkout = await createNativeCheckoutOwner(root).resolve({
      project: { id: 'fixture-project', path: fixture.project },
      owner: { kind: 'native-session', botId: 'fixture-bot', sessionId: work.sessionId },
    });
    expect(checkout).toMatchObject({ state: 'ready', baseBranch: 'main', projectPath: fixture.project });
    expect(checkout.directory).not.toBe(fixture.project);
    expect(await fs.readFile(path.join(checkout.directory, 'README.md'), 'utf8')).toBe('Synthetic Bot project.\n');
    const snapshot = JSON.parse(await fs.readFile(path.join(root, 'space-transfer', `${fixture.spaceId}.json`), 'utf8'));
    expect(snapshot).toMatchObject({ source, directory: checkout.directory });
    const journey = JSON.parse(await fs.readFile(path.join(root, 'spaces', 'records', `${fixture.spaceId}.json`), 'utf8'));
    expect(journey).toMatchObject({
      source, repository: checkout.directory, spacePath: work.directory,
    });
    expect(await fixture.spaces.manager.verify(fixture.spaceId)).toEqual([]);
    await receipt('native-checkout', checkout);
    await receipt('native-snapshot', snapshot);
    await receipt('native-journey', journey);

    await call('session.send', { sessionId: work.sessionId,
      prompt: 'LIVE_BOT_EDIT: Read README.md, then replace it with exactly "Synthetic Bot correction." followed by a newline.' });
    await expect.poll(async () => (await fixture.seen()).flatMap((entry) => entry.messages).find((message) =>
      message.role === 'tool' && message.tool_call_id === 'call_fixture_edit'),
    { timeout: 120_000, interval: 1_000 }).toBeDefined();
    expect((await fixture.seen()).flatMap((entry) => entry.messages).find((message) =>
      message.role === 'tool' && message.tool_call_id === 'call_fixture_read').content).toContain('Synthetic Bot project.');
    const result = await fixture.spaces.journey.previewApply(fixture.spaceId);
    await receipt('native-code-out', result);
    await receipt('native-edit-inferences', await fixture.seen());
    await receipt('native-edit-messages', await messages());
    expect(result.association).toEqual({ spaceId: fixture.spaceId, source });
    expect(result.changedPaths).toBe(1);
    const exported = await botGit(checkout.directory, ['show', `${result.result}:README.md`]);
    expect(exported).toBe('Synthetic Bot correction.\n');
    expect((await botGit(checkout.directory, ['rev-parse', `refs/openchamber/spaces/${fixture.spaceId}/result`])).trim()).toBe(result.result);
    expect((await botGit(checkout.directory, ['rev-parse', 'HEAD'])).trim()).toBe(checkout.baseSha);
    expect(await fs.readFile(path.join(checkout.directory, 'README.md'), 'utf8')).toBe('Synthetic Bot project.\n');
    expect(await fs.readFile(path.join(fixture.project, 'README.md'))).toEqual(fixture.primary.file);
    expect(await fs.readFile(path.join(fixture.project, '.git/index'))).toEqual(fixture.primary.index);
    await receipt('native-export-bytes', { exported, primary: fixture.primary.file.toString(),
      primaryIndexHash: createHash('sha256').update(fixture.primary.index).digest('hex') });
    expect(fixture.failures).toEqual([]);
  }, 180_000);

  it('retains exact native calculator bytes before the independent interactive answer in Docker', async () => {
    await proveLiveCalculatorArtifact({ fixture, work, call, receipt, root });
  }, 180_000);

  it('seals managed calculator checkpoints, replays an equivalent call and proves the exact retained fix inside Docker', async () => {
    const checkout = await createNativeCheckoutOwner(root).resolve({
      project: { id: 'fixture-project', path: fixture.project },
      owner: { kind: 'native-session', botId: 'fixture-bot', sessionId: work.sessionId },
    });
    const ledgerPath = path.join(root, 'bots/native-work-correction', `${digestMutationInput({ sessionId: work.sessionId })}.json`);
    // The ordinary preview above imports objects, but never enters correction.
    await expect(fs.stat(ledgerPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await turn('RESTORE_README');
    const start = await readLiveSpaceState(fixture, work.directory);
    fixture.capability.available = false;
    try {
      const refusal = JSON.parse(await turn('SEAL_UNAVAILABLE'));
      await receipt('checkpoint-capability-refusal', refusal);
      expect(refusal).toEqual({ schemaVersion: 1, ok: false, action: 'work.checkpoint',
        error: { message: 'The isolated bot operation needs host attention.', kind: 'runtime' } });
      await expect(fs.stat(ledgerPath)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readLiveSpaceState(fixture, work.directory)).toEqual(start);
    } finally { fixture.capability.available = true; }

    await turn('REGRESSION_WRITE');
    const regressionState = await readLiveSpaceState(fixture, work.directory);
    const regression = JSON.parse(await turn('SEAL_REGRESSION'));
    await receipt('checkpoint-regression-reply', regression);
    expect(regression).toEqual({ schemaVersion: 1, ok: true, action: 'work.checkpoint', data: {
      phase: 'regression', parentSha: checkout.baseSha, resultSha: expect.stringMatching(/^[a-f0-9]{40}$/),
      association: { spaceId: fixture.spaceId, source: { kind: 'native-bot-checkout',
        projectDirectory: fixture.project, projectId: 'fixture-project', botId: 'fixture-bot', sessionId: work.sessionId } },
    } });
    expect(await readLiveSpaceState(fixture, work.directory)).toEqual(regressionState);
    expect(JSON.parse(await turn('SEAL_REGRESSION_REPLAY'))).toEqual(regression);
    expect(await readLiveSpaceState(fixture, work.directory)).toEqual(regressionState);
    await turn('FIX_WRITE');
    const fixState = await readLiveSpaceState(fixture, work.directory);
    const fix = JSON.parse(await turn('SEAL_FIX'));
    await receipt('checkpoint-fix-reply', fix);
    expect(fix).toEqual({ schemaVersion: 1, ok: true, action: 'work.checkpoint', data: {
      ...regression.data, phase: 'fix', parentSha: regression.data.resultSha,
      resultSha: expect.stringMatching(/^[a-f0-9]{40}$/),
    } });
    expect(await readLiveSpaceState(fixture, work.directory)).toEqual(fixState);
    await receipt('checkpoint-ledger', JSON.parse(await fs.readFile(ledgerPath, 'utf8')));
    await turn('LATER_WRITE');
    const later = await readLiveSpaceState(fixture, work.directory);
    const proof = await fixture.chats.proveNativeWork(work.sessionId);
    await receipt('checkpoint-proof', proof);
    expect(proof).toMatchObject({
      resultSha: fix.data.resultSha, association: fix.data.association,
      execution: { spaceId: fixture.spaceId, directory: work.directory },
      snapshot: { headSha: fix.data.resultSha, testSha: regression.data.resultSha, fixSha: fix.data.resultSha, testFiles: ['value.test.js'] },
      proof: { status: 'passed', command: '/usr/local/bin/node', args: ['--test', 'value.test.js'],
        testSha: regression.data.resultSha, fixSha: fix.data.resultSha, testExitCode: 1, fixExitCode: 0 },
    });
    const observations = await readLiveProofObservations(fixture);
    await receipt('checkpoint-proof-observations', observations);
    expect(observations).toEqual([{ head: regression.data.resultSha, value: 1 }, { head: fix.data.resultSha, value: 5 }]);
    expect(await readLiveSpaceState(fixture, work.directory)).toEqual(later);
    expect(await fs.readFile(path.join(checkout.directory, 'value.js'), 'utf8')).toBe(calculatorFix);
    expect(await fs.readFile(path.join(checkout.directory, 'value.test.js'), 'utf8')).toBe(calculatorRegression);
    expect(await fs.readFile(path.join(fixture.project, 'README.md'))).toEqual(fixture.primary.file);
    expect(await fs.readFile(path.join(fixture.project, '.git/index'))).toEqual(fixture.primary.index);
    expect(await fs.readFile(path.join(fixture.project, 'value.js'), 'utf8')).toBe('export const value = 1;\n');
    await receipt('checkpoint-space-states', { start, regressionState, fixState, later });
    expect(fixture.failures).toEqual([]);
  }, 360_000);
});
