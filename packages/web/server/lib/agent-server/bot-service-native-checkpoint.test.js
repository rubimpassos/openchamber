import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { cleanupTransfers } from './space-transfer.fixture.js';
import { checkpointFixture, regressionTest, runCalculator } from './bot-service-native-checkpoint.test-support.js';
import { checkoutMutation } from './bot-service-native-checkout.test-support.js';
import { BOT_SERVICE_ROUTE } from './bot-service-contract.js';
import { readBoundedBody } from './agent-upstream.js';

afterEach(cleanupTransfers);

it('reads promoted start -> regression -> fix evidence over authenticated HTTP without changing either checkout', async () => {
  const f = await checkpointFixture();
  fs.writeFileSync(path.join(f.inside, 'calculator.test.cjs'), regressionTest);
  expect(await runCalculator(f.inside)).toMatchObject({ code: 1, stderr: expect.stringContaining('-1 !== 5') });
  const regression = await f.codeOut.snapshotNativeCheckpoint({ ...f.retained, parent: f.arrived.start });
  const request = f.capture(regression.result);
  f.current.request = structuredClone(request);
  const before = f.state();

  expect(await f.port.readCheckpoint(request)).toEqual({
    source: f.source, ...request.checkpoint, testFiles: ['calculator.test.cjs'],
  });
  expect(f.state()).toEqual(before);
  fs.writeFileSync(path.join(f.inside, 'calculator.cjs'), 'module.exports = (a, b) => a + b;\n');
  expect((await runCalculator(f.inside)).code).toBe(0);
  const fixed = await f.codeOut.snapshotNativeCheckpoint({ ...f.retained, parent: regression.result });
  const fixRequest = f.capture(regression.result, fixed.result, regression.result);
  f.current.request = structuredClone(fixRequest);
  const beforeFixRead = f.state();
  expect(await f.port.readCheckpoint(fixRequest)).toEqual({
    source: f.source, ...fixRequest.checkpoint, testFiles: ['calculator.test.cjs'],
  });
  expect(f.state()).toEqual(beforeFixRead);
  for (const [commit, exit] of [[regression.result, 1], [fixed.result, 0]]) {
    const directory = path.join(f.host.root, `observed-${exit}`);
    fs.mkdirSync(directory);
    for (const name of ['calculator.cjs', 'calculator.test.cjs']) {
      fs.writeFileSync(path.join(directory, name), f.g(['show', `${commit}:${name}`]));
    }
    expect((await runCalculator(directory)).code).toBe(exit);
  }
});

async function regressionFixture() {
  const f = await checkpointFixture();
  fs.writeFileSync(path.join(f.inside, 'calculator.test.cjs'), regressionTest);
  const regression = await f.codeOut.snapshotNativeCheckpoint({ ...f.retained, parent: f.arrived.start });
  const request = f.capture(regression.result);
  f.current.request = structuredClone(request);
  return { ...f, regression, request };
}

it('requires exact current durable association before dispatch and after receipt', async () => {
  const f = await regressionFixture();
  f.current.request.checkpoint.spaceId = '111111111111';
  await expect(f.port.readCheckpoint(f.request)).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });
  expect(f.requests).toEqual([]);
  f.current.request = structuredClone(f.request);
  f.controls.after = async () => { f.current.allowed = false; };

  await expect(f.port.readCheckpoint(f.request)).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });
  expect(f.requests).toHaveLength(1);
});

it('freezes the full captured input while the Agent answers', async () => {
  const f = await regressionFixture();
  f.controls.after = async () => {
    f.request.checkpoint.resultSha = '0'.repeat(40);
    f.request.owner.botId = 'changed';
    f.request.project.path = '/changed';
  };

  expect(await f.port.readCheckpoint(f.request)).toMatchObject({
    ...f.current.request.checkpoint, source: f.source, testFiles: ['calculator.test.cjs'],
  });
});

it.each(['projectId', 'botId', 'sessionId', 'projectDirectory', 'spaceId', 'startSha', 'regressionSha', 'resultSha', 'parentSha'])(
  'refuses an unrelated %s reply even under the correct request digest', async (field) => {
    const f = await regressionFixture();
    f.controls.reply = (reply) => ['projectId', 'botId', 'sessionId', 'projectDirectory'].includes(field)
      ? { ...reply, source: { ...reply.source, [field]: {
        projectId: 'other', botId: 'other', sessionId: 'ses_other', projectDirectory: f.host.root,
      }[field] } }
      : { ...reply, [field]: field === 'spaceId' ? '111111111111' : '0'.repeat(40) };

    await expect(f.port.readCheckpoint(f.request)).rejects.toMatchObject({ code: 'BOT_EXECUTION_UNRELATED_REPLY' });
  });

it('refuses proper but different Agent owner and registered project keys', async () => {
  const f = await regressionFixture();
  const operation = 'native-checkout-read-checkpoint';
  const invoke = async (input) => {
    const response = await f.upstream.request({ method: 'POST', path: `${BOT_SERVICE_ROUTE}/${operation}`,
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
    return { status: response.statusCode, body: JSON.parse(await readBoundedBody(response, 65536)) };
  };
  const wire = { projectId: f.nativeRequest.project.id, owner: f.nativeRequest.owner, checkpoint: f.request.checkpoint };
  for (const owner of [{ ...wire.owner, botId: 'other' }, { ...wire.owner, sessionId: 'ses_other' }]) {
    expect(await invoke({ ...wire, owner })).toMatchObject({ status: 409, body: { code: 'BOT_WORKTREE_OWNERSHIP' } });
  }
  f.deps.readSettings = async () => ({ projects: [{ ...f.production.project, id: 'other' }] });
  expect(await invoke({ ...wire, projectId: 'other' })).toMatchObject({ status: 409, body: { code: 'BOT_WORKTREE_OWNERSHIP' } });
  f.controls.registered = false;
  f.deps.readSettings = async () => ({ projects: [] });
  expect(await invoke(wire)).toMatchObject({ status: 403, body: { code: 'agent_project_unregistered' } });
});

it('refuses extra paths, commands, refs and malformed checkpoint IDs before execution', async () => {
  const f = await regressionFixture();
  const wire = { projectId: f.nativeRequest.project.id, owner: f.nativeRequest.owner, checkpoint: f.request.checkpoint };
  for (const change of [
    { directory: f.repo }, { command: 'status' }, { ref: 'HEAD' },
    { checkpoint: { ...wire.checkpoint, resultSha: 'HEAD' } },
    { checkpoint: { ...wire.checkpoint, sourceDirectory: f.repo } },
  ]) {
    const response = await f.upstream.request({ method: 'POST', path: `${BOT_SERVICE_ROUTE}/native-checkout-read-checkpoint`,
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...wire, ...change }) });
    expect(response.statusCode).toBe(400);
    await readBoundedBody(response, 65536);
  }
  expect(f.requests).toEqual([]);
  const unauthenticated = await fetch(`${f.server.origin}${BOT_SERVICE_ROUTE}/native-checkout-read-checkpoint`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(wire),
  });
  expect(unauthenticated.status).toBe(401);
});

it('refuses changed start, wrong parent, different Space and unpinned ordinary results', async () => {
  const f = await regressionFixture();
  for (const [change, code] of [
    [{ startSha: '0'.repeat(40), parentSha: '0'.repeat(40) }, 'BOT_ISOLATED_RESULT_NOT_PROMOTED'],
    [{ parentSha: '0'.repeat(40) }, 'BOT_NATIVE_CHECKPOINT_ORDER'],
    [{ spaceId: '111111111111' }, 'BOT_EXECUTION_FAILED'],
  ]) {
    const request = { ...f.request, checkpoint: { ...f.request.checkpoint, ...change } };
    f.current.request = structuredClone(request);
    await expect(f.port.readCheckpoint(request)).rejects.toMatchObject({ code });
  }
  fs.writeFileSync(path.join(f.inside, 'ordinary-file'), 'ordinary preview\n');
  const ordinary = await f.codeOut.bringCodeOut(f.retained);
  f.current.request = structuredClone(f.request);
  await expect(f.port.readCheckpoint(f.request)).rejects.toMatchObject({ code: 'BOT_ISOLATED_RESULT_NOT_PROMOTED' });
  const request = f.capture(ordinary.result);
  f.current.request = structuredClone(request);
  await expect(f.port.readCheckpoint(request)).rejects.toMatchObject({ code: 'BOT_GIT_LOCAL_FAILED' });
});

it('uses the existing regression-file policy on the actual promoted fix tree', async () => {
  const f = await regressionFixture();
  fs.writeFileSync(path.join(f.inside, 'calculator.test.cjs'), 'changed test\n');
  const fixed = await f.codeOut.snapshotNativeCheckpoint({ ...f.retained, parent: f.regression.result });
  const request = f.capture(f.regression.result, fixed.result, f.regression.result);
  f.current.request = structuredClone(request);
  const before = f.state();

  await expect(f.port.readCheckpoint(request)).rejects.toMatchObject({ code: 'BOT_NATIVE_CHECKPOINT_REGRESSION_INVALID' });
  expect(f.state()).toEqual(before);
});

it('the pinned provenance refusal turns red when that protection is removed in a disposable handler', async () => {
  const f = await regressionFixture();
  expect(await f.port.readCheckpoint(f.request)).toMatchObject({ resultSha: f.regression.result });
  f.g(['update-ref', '-d', `refs/openchamber/spaces/${f.request.checkpoint.spaceId}/checkpoints/${f.regression.result}`]);
  const probe = () => expect(f.port.readCheckpoint(f.request)).rejects.toMatchObject({ code: 'BOT_GIT_LOCAL_FAILED' });
  await probe();
  const mutant = await checkoutMutation(f.host.root, { module: '../bots/agent-execution-native-checkout.ts',
    from: 'new Set([regressionSha, resultSha])', to: 'new Set([])' });
  const handlers = mutant.createBotNativeCheckoutExecutionHandlers(f.deps);
  const original = f.handlers['native-checkout-read-checkpoint'];
  f.handlers['native-checkout-read-checkpoint'] = handlers['native-checkout-read-checkpoint'];
  await expect(probe()).rejects.toThrow('promise resolved');
  f.handlers['native-checkout-read-checkpoint'] = original;
  await probe();
});

it('checks the actual single parent even when both commits have retained pins', async () => {
  const f = await regressionFixture();
  fs.writeFileSync(path.join(f.inside, 'calculator.cjs'), 'module.exports = (a, b) => a + b;\n');
  const ordinary = await f.codeOut.bringCodeOut(f.retained);
  const request = f.capture(f.regression.result, ordinary.result, f.regression.result);
  f.current.request = structuredClone(request);
  f.g(['update-ref', `refs/openchamber/spaces/${request.checkpoint.spaceId}/checkpoints/${ordinary.result}`, ordinary.result]);

  await expect(f.port.readCheckpoint(request)).rejects.toMatchObject({ code: 'BOT_NATIVE_CHECKPOINT_ORDER' });
});
