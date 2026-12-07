import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanupTransfers } from './space-transfer.fixture.js';
import { checkpointFixture, regressionTest, runCalculator } from './bot-service-native-checkpoint.test-support.js';
import { createBotNativeCheckoutExecutionHandlers } from '../bots/agent-execution-native-checkout.js';
import { createAgentBotNativeCheckouts } from './bot-service-native-checkout.js';
import { botBoundaryError, BOT_SERVICE_ROUTE } from './bot-service-contract.js';
import { readBoundedBody } from './agent-upstream.js';
import { checkoutMutation } from './bot-service-native-checkout.test-support.js';

afterEach(cleanupTransfers);

async function correctionFixture() {
  const f = await checkpointFixture();
  const association = { spaceId: f.retained.spaceId, source: f.source };
  const inspection = { ...f.nativeRequest, association };
  fs.writeFileSync(path.join(f.inside, 'calculator.test.cjs'), regressionTest);
  expect((await runCalculator(f.inside)).code).toBe(1);
  const regression = await f.codeOut.snapshotNativeCheckpoint({ ...f.retained, parent: f.arrived.start });
  fs.writeFileSync(path.join(f.inside, 'calculator.cjs'), 'module.exports = (a, b) => a + b;\n');
  const fixed = await f.codeOut.snapshotNativeCheckpoint({ ...f.retained, parent: regression.result });
  const adoption = { ...inspection, resultSha: fixed.result };
  const assertCurrent = f.admission.assertCurrent;
  f.admission.assertCurrent = async (request) => {
    expect(Object.isFrozen(request.association)).toBe(true);
    expect(Object.isFrozen(request.association.source)).toBe(true);
    return assertCurrent(request);
  };
  const primary = () => ({
    files: Object.fromEntries(Object.entries(f.state().primary).filter(([name]) => name !== '.git' && !name.startsWith('.git/'))),
    index: fs.readFileSync(path.join(f.projectDirectory, '.git/index')),
    head: fs.readFileSync(path.join(f.projectDirectory, '.git/HEAD')),
    config: fs.readFileSync(path.join(f.projectDirectory, '.git/config')),
    sha: f.host.sh(f.projectDirectory, ['rev-parse', 'HEAD']),
  });
  return { ...f, association, inspection, adoption, regression, fixed, primary };
}

it('inspects, adopts the exact associated result and inspects its test/fix snapshot over authenticated HTTP', async () => {
  const f = await correctionFixture();
  f.current.request = structuredClone(f.inspection);
  const before = f.state();

  const initial = await f.port.inspect(f.inspection);

  expect(initial).toMatchObject({ headSha: f.arrived.start, remoteSha: null });
  expect(f.state()).toEqual(before);
  const primary = f.primary();
  f.current.request = structuredClone(f.adoption);
  expect(await f.port.adoptIsolated(f.adoption)).toEqual({ headSha: f.fixed.result });
  expect((await runCalculator(f.repo)).code).toBe(0);
  f.current.request = structuredClone(f.inspection);
  const snapshot = await f.port.inspect(f.inspection);
  expect(snapshot).toMatchObject({ headSha: f.fixed.result, remoteSha: null,
    testSha: f.regression.result, fixSha: f.fixed.result, testFiles: ['calculator.test.cjs'] });
  expect(snapshot.diff).toContain('a + b');
  expect(f.primary()).toEqual(primary);
});

it('resumes the existing exact adoption intent and repeats the same receipt after response loss and restart', async () => {
  const f = await correctionFixture();
  f.current.request = structuredClone(f.adoption);
  const primary = f.primary();
  const rename = fsp.rename.bind(fsp);
  const file = `${f.repo}.json`;
  const interrupted = vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
    await rename(from, to);
    if (to === file && JSON.parse(fs.readFileSync(file, 'utf8')).state === 'adopting') {
      throw Object.assign(new Error('Controlled interruption after intent persistence'), { code: 'EIO' });
    }
  });
  try { await expect(f.port.adoptIsolated(f.adoption)).rejects.toMatchObject({ code: 'BOT_EXECUTION_FAILED' }); }
  finally { interrupted.mockRestore(); }
  const intent = JSON.parse(fs.readFileSync(file, 'utf8'));
  expect(intent).toMatchObject({ state: 'adopting', adoption: { fromSha: f.arrived.start, resultSha: f.fixed.result,
    association: f.association, resultRef: `refs/openchamber/spaces/${f.association.spaceId}/result` } });
  const changed = { ...f.adoption, resultSha: f.regression.result };
  f.current.request = structuredClone(changed);
  await expect(f.port.adoptIsolated(changed)).rejects.toMatchObject({ code: 'BOT_ISOLATED_RESULT_NOT_PROMOTED' });
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(intent);
  f.current.request = structuredClone(f.adoption);
  f.controls.after = async () => { throw botBoundaryError('BOT_EXECUTION_FAILED', 503); };
  Object.assign(f.handlers, createBotNativeCheckoutExecutionHandlers(f.deps));
  await expect(f.port.adoptIsolated(f.adoption)).rejects.toMatchObject({ code: 'BOT_EXECUTION_FAILED', status: 503 });
  const ready = fs.readFileSync(file, 'utf8');
  expect(JSON.parse(ready).state).toBe('ready');
  f.controls.after = null;
  Object.assign(f.handlers, createBotNativeCheckoutExecutionHandlers(f.deps));
  const reopened = createAgentBotNativeCheckouts(f.upstream, f.admission);

  expect(await reopened.adoptIsolated(f.adoption)).toEqual({ headSha: f.fixed.result });
  expect(fs.readFileSync(file, 'utf8')).toBe(ready);
  expect((await runCalculator(f.repo)).code).toBe(0);
  expect(f.primary()).toEqual(primary);
});

it.each(['inspect', 'adoptIsolated'])('requires current captured admission before and after %s', async (method) => {
  const f = await correctionFixture();
  const request = method === 'inspect' ? f.inspection : f.adoption;
  f.current.request = structuredClone(request);
  f.current.allowed = false;
  const before = f.state();
  await expect(f.port[method](request)).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });
  expect(f.requests).toEqual([]);
  expect(f.state()).toEqual(before);
  f.current.allowed = true;
  f.controls.after = async () => { f.current.allowed = false; };

  await expect(f.port[method](request)).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });
  expect(f.requests).toHaveLength(1);
  if (method === 'adoptIsolated') expect(f.g(['rev-parse', 'HEAD']).trim()).toBe(f.fixed.result);
  else expect(f.state()).toEqual(before);
});

it.each(['inspect', 'adoptIsolated'])('freezes %s capture before awaiting admission and the HTTP reply', async (method) => {
  const f = await correctionFixture();
  const request = structuredClone(method === 'inspect' ? f.inspection : f.adoption);
  f.current.request = structuredClone(request);
  const assertCurrent = f.admission.assertCurrent;
  let calls = 0;
  f.admission.assertCurrent = async (captured) => {
    if (++calls === 1) {
      request.association.source.sessionId = 'ses_changed';
      request.association.spaceId = '111111111111';
      request.owner.botId = 'changed';
      request.project.path = '/changed';
      if ('resultSha' in request) request.resultSha = f.regression.result;
    }
    return assertCurrent(captured);
  };

  const result = await f.port[method](request);

  expect(result.headSha).toBe(method === 'inspect' ? f.arrived.start : f.fixed.result);
  expect(calls).toBe(2);
});

it.each(['inspect', 'adoptIsolated'])('refuses unrelated association, invalid snapshot or result replies for %s', async (method) => {
  const f = await correctionFixture();
  const request = method === 'inspect' ? f.inspection : f.adoption;
  f.current.request = structuredClone(request);
  for (const field of ['spaceId', 'source', 'result']) {
    f.controls.reply = (reply) => {
      if (field === 'spaceId') return { ...reply, association: { ...reply.association, spaceId: '111111111111' } };
      if (field === 'source') return { ...reply, association: { ...reply.association,
        source: { ...reply.association.source, sessionId: 'ses_other' } } };
      return method === 'inspect' ? { ...reply, snapshot: { ...reply.snapshot, fixSha: f.fixed.result } }
        : { ...reply, headSha: f.regression.result };
    };
    await expect(f.port[method](request)).rejects.toMatchObject({ code: 'BOT_EXECUTION_UNRELATED_REPLY' });
  }
});

it.each(['inspect', 'adoptIsolated'])('independently refuses wrong owner, source, Space or unregistered Agent scope for %s', async (method) => {
  const f = await correctionFixture();
  const operation = method === 'inspect' ? 'native-checkout-inspect' : 'native-checkout-adopt-isolated';
  const wire = { projectId: f.nativeRequest.project.id, owner: f.nativeRequest.owner, association: f.association };
  if (method === 'adoptIsolated') wire.resultSha = f.fixed.result;
  const invoke = async (input) => {
    const response = await f.upstream.request({ method: 'POST', path: `${BOT_SERVICE_ROUTE}/${operation}`,
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
    return { status: response.statusCode, body: JSON.parse(await readBoundedBody(response, 65536)) };
  };
  const before = f.state();
  for (const change of [
    { owner: { ...wire.owner, botId: 'other' } },
    { association: { ...f.association, source: { ...f.source, projectDirectory: f.host.root } } },
  ]) {
    expect(await invoke({ ...wire, ...change })).toMatchObject({ status: 409, body: { code: 'BOT_ISOLATED_SOURCE_MISMATCH' } });
  }
  expect((await invoke({ ...wire, association: { ...f.association, spaceId: '111111111111' } })).status).not.toBe(200);
  f.controls.registered = false;
  expect(await invoke(wire)).toMatchObject({ status: 403, body: { code: 'agent_project_unregistered' } });
  expect(f.state()).toEqual(before);
});

it('keeps a dirty checkout on inspection and adoption refusal without persisting an intent', async () => {
  const f = await correctionFixture();
  fs.writeFileSync(path.join(f.repo, 'retained-note'), 'local work\n');
  const before = f.state();
  const descriptor = fs.readFileSync(`${f.repo}.json`, 'utf8');
  for (const [method, request] of [['inspect', f.inspection], ['adoptIsolated', f.adoption]]) {
    f.current.request = structuredClone(request);
    await expect(f.port[method](request)).rejects.toMatchObject({ code: 'BOT_WORKTREE_DIRTY' });
  }
  expect(f.state()).toEqual(before);
  expect(fs.readFileSync(`${f.repo}.json`, 'utf8')).toBe(descriptor);
});

it('requires authenticated strict bounded requests for both operations', async () => {
  const f = await correctionFixture();
  const wire = { projectId: f.nativeRequest.project.id, owner: f.nativeRequest.owner, association: f.association };
  for (const operation of ['native-checkout-inspect', 'native-checkout-adopt-isolated']) {
    const input = operation === 'native-checkout-inspect' ? wire : { ...wire, resultSha: f.fixed.result };
    const unauthenticated = await fetch(`${f.server.origin}${BOT_SERVICE_ROUTE}/${operation}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
    });
    expect(unauthenticated.status).toBe(401);
    for (const change of [{ directory: f.repo }, { command: 'status' }, { ref: 'HEAD' },
      { association: { ...f.association, sourceDirectory: f.repo } }, { projectId: 'p'.repeat(257) }]) {
      const response = await f.upstream.request({ method: 'POST', path: `${BOT_SERVICE_ROUTE}/${operation}`,
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...input, ...change }) });
      expect(response.statusCode).toBe(400);
      await readBoundedBody(response, 65536);
    }
  }
  expect(f.requests).toEqual([]);
});

it('the current-admission refusal turns red without the new write gate and passes with it', async () => {
  const f = await correctionFixture();
  f.current.request = structuredClone(f.adoption);
  f.current.allowed = false;
  const probe = async (port) => {
    const before = f.state();
    await expect(port.adoptIsolated(f.adoption)).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });
    expect(f.state()).toEqual(before);
  };
  await probe(f.port);
  const mutant = await checkoutMutation(f.host.root, {
    from: "await admission.assertCurrent(request);\n      const result = await call('native-checkout-adopt-isolated', wire, options);",
    to: "const result = await call('native-checkout-adopt-isolated', wire, options);",
  });
  // The post-receipt check survives; the same probe must still catch the write.
  const mutated = mutant.createAgentBotNativeCheckouts(f.upstream, f.admission);
  await expect(probe(mutated)).rejects.toMatchObject({ name: 'AssertionError' });
  expect(f.g(['rev-parse', 'HEAD']).trim()).toBe(f.fixed.result);
  await probe(f.port);
});
