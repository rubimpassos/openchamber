import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { cleanupTransfers, ID, transferFixture } from './space-transfer.fixture.js';
import { createCodeOut } from '../spaces/code-out.js';
import { createSpaceRecords } from '../spaces/space-records.js';
import { runCommand } from '../spaces/run-command.js';
import { hostState } from '../spaces/code-in-bait.js';
import { mutationModule } from '../bots/native-work-correction.test-support.js';
import { makeResultBundle } from '../spaces/transfer-bundle.js';
import { readBoundedBody } from './agent-upstream.js';
import { createAgentSpaceTransfer } from './space-transfer.js';

afterEach(cleanupTransfers);

const calculator = 'module.exports = (a, b) => a - b;\n';
const fixedCalculator = 'module.exports = (a, b) => a + b;\n';
const regressionTest = 'const assert = require("node:assert/strict");\nconst add = require("./calculator.cjs");\nassert.equal(add(2, 3), 5);\n';
const runCalculator = (directory) => runCommand(process.execPath, [path.join(directory, 'calculator.test.cjs')],
  { cwd: directory, timeoutMs: 5000, maxOutputBytes: 8192 });
const checkoutState = (f, directory) => {
  const git = (args) => f.host.sh(directory, args);
  return { head: git(['rev-parse', 'HEAD']), index: fs.readFileSync(path.resolve(directory, git(['rev-parse', '--git-path', 'index']).trim())),
    files: Object.fromEntries(Object.entries(hostState(directory)).filter(([name]) => name !== '.git' && !name.startsWith('.git/'))) };
};

async function calculatorSequence(factory = createCodeOut) {
  const f = await transferFixture({ nativeCheckout: true });
  fs.writeFileSync(path.join(f.repo, 'calculator.cjs'), calculator);
  fs.writeFileSync(path.join(f.repo, 'calculator.test.cjs'),
    'const assert = require("node:assert/strict");\nassert.equal(require("./calculator.cjs")(1, 0), 1);\n');
  f.g(['add', 'calculator.cjs', 'calculator.test.cjs']);
  f.g(['commit', '--no-gpg-sign', '-m', 'Calculator start']);
  const arrived = await f.codeIn.bringCodeIn({ ...f.input, mode: 'clean' });
  await f.codeIn.sendHistory({ ...f.input, spacePath: arrived.spacePath, base: arrived.base });
  const inside = f.local.local(arrived.spacePath);
  const retained = { repository: f.repo, spaceId: ID, spacePath: arrived.spacePath };
  createSpaceRecords({ dataDir: f.dependencies.dataDir }).write(ID, {
    repository: f.repo, source: f.source, spacePath: arrived.spacePath, base: arrived.base,
    network: { mode: 'open', domains: [] },
  });
  const primary = checkoutState(f, f.projectDirectory);
  const checkout = checkoutState(f, f.repo);
  expect((await runCalculator(inside)).code).toBe(0);
  fs.writeFileSync(path.join(inside, 'calculator.test.cjs'), 'staged draft\n');
  f.host.sh(inside, ['add', 'calculator.test.cjs']);
  fs.writeFileSync(path.join(inside, 'calculator.test.cjs'), regressionTest);
  const regressionState = checkoutState(f, inside);
  expect(await runCalculator(inside)).toMatchObject({ code: 1, stderr: expect.stringContaining('-1 !== 5') });

  const regression = await factory(f.dependencies).snapshotNativeCheckpoint({
    ...retained, source: f.source, parent: arrived.start,
  });

  expect(checkoutState(f, inside)).toEqual(regressionState);
  fs.writeFileSync(path.join(inside, 'calculator.cjs'), fixedCalculator);
  const fixState = checkoutState(f, inside);
  expect((await runCalculator(inside)).code).toBe(0);
  const ordinary = await createCodeOut(f.dependencies).bringCodeOut(retained);
  const fixed = await factory(f.dependencies).snapshotNativeCheckpoint({
    ...retained, source: f.source, parent: regression.result,
  });
  expect(f.g(['show', '-s', '--format=%P', ordinary.result]).trim()).toBe(arrived.start);
  expect(fixed.result).not.toBe(ordinary.result);
  for (const [receipt, parent, implementation, exit] of [
    [regression, arrived.start, calculator, 1], [fixed, regression.result, fixedCalculator, 0],
  ]) {
    expect(receipt).toMatchObject({ parent, association: { spaceId: ID, source: f.source } });
    expect(f.g(['show', '-s', '--format=%P', receipt.result]).trim()).toBe(parent);
    expect(f.g(['rev-parse', `refs/openchamber/spaces/${ID}/checkpoints/${receipt.result}`]).trim()).toBe(receipt.result);
    expect(f.g(['show', `${receipt.result}:calculator.cjs`])).toBe(implementation);
    expect(f.g(['show', `${receipt.result}:calculator.test.cjs`])).toBe(regressionTest);
    const inspected = path.join(f.host.root, `checked-${exit}`);
    fs.mkdirSync(inspected);
    for (const name of ['calculator.cjs', 'calculator.test.cjs']) {
      fs.writeFileSync(path.join(inspected, name), f.g(['show', `${receipt.result}:${name}`]));
    }
    expect((await runCalculator(inspected)).code).toBe(exit);
  }
  expect(f.g(['rev-parse', `refs/openchamber/spaces/${ID}/result`]).trim()).toBe(fixed.result);
  expect(checkoutState(f, inside)).toEqual(fixState);
  expect(checkoutState(f, f.repo)).toEqual(checkout);
  expect(checkoutState(f, f.projectDirectory)).toEqual(primary);
  expect(fs.readdirSync(path.join(f.dependencies.dataDir, 'spaces/transfers'))).toEqual([]);
  expect(f.production.state.requests).toEqual([]);
}

it('carries calculator regression and fix through fresh authenticated split adapters with exact pinned parents', async () => {
  await calculatorSequence();
});

it('the fresh-parent proof fails without importing the pinned bundle and passes with it', async () => {
  const f = await transferFixture({ nativeCheckout: true });
  const mutant = await mutationModule(f.host.root, { name: 'split parent bundle', module: '../spaces/agent-code-transfer.ts',
    from: 'if (checkpoint && checkpoint.parent !== checkpoint.start) {', to: 'if (false) {' });

  await expect(calculatorSequence((options) => mutant.createAgentCodeOut({ ...options, localCodeOut: createCodeOut })))
    .rejects.toMatchObject({ code: 'native_checkpoint_parent_invalid' });
  await calculatorSequence();
});

it('refuses an ordinary result as a split parent before taking another Space snapshot', async () => {
  const f = await transferFixture({ nativeCheckout: true });
  const arrived = await f.codeIn.bringCodeIn({ ...f.input, mode: 'clean' });
  const inside = f.local.local(arrived.spacePath);
  fs.writeFileSync(path.join(inside, 'ordinary-edit'), 'ordinary preview\n');
  const request = { ...f.input, spacePath: arrived.spacePath };
  const ordinary = await f.codeOut.bringCodeOut(request);

  await expect(createCodeOut(f.dependencies).snapshotNativeCheckpoint({ ...request, parent: ordinary.result }))
    .rejects.toMatchObject({ code: 'native_checkpoint_parent_invalid' });

  expect(f.host.sh(inside, ['rev-parse', 'refs/openchamber/result']).trim()).toBe(ordinary.result);
  expect(f.g(['for-each-ref', '--format=%(refname)', `refs/openchamber/spaces/${ID}/checkpoints/`])).toBe('');
  expect(f.g(['rev-parse', `refs/openchamber/spaces/${ID}/result`]).trim()).toBe(ordinary.result);
  expect(fs.readdirSync(path.join(f.dependencies.dataDir, 'spaces/transfers'))).toEqual([]);
});

async function assertAgentParent(factory) {
  const f = await transferFixture({ nativeCheckout: true });
  const arrived = await f.codeIn.bringCodeIn({ ...f.input, mode: 'clean' });
  const request = { ...f.input, spacePath: arrived.spacePath };
  const first = await f.codeOut.snapshotNativeCheckpoint({ ...request, parent: arrived.start });
  fs.writeFileSync(path.join(f.local.local(arrived.spacePath), 'ordinary-edit'), 'ordinary preview\n');
  const ordinary = await f.codeOut.bringCodeOut(request);
  const file = path.join(f.host.root, 'ordinary.bundle');
  await makeResultBundle(f.host.git, f.repo, file, { ...arrived, spaceId: ID, result: ordinary.result, caps: f.caps });

  const expected = { start: arrived.start, parent: first.result, result: ordinary.result };
  let failure;
  if (factory) {
    try { await factory({ dataDir: f.dataDir, caps: f.caps, git: f.host.git, environment: f.host.environment })
      .promote(f.repo, ID, file, expected, f.source); }
    catch (error) { failure = error; }
  } else {
    const response = await f.upstream.request({ method: 'POST', path: f.route('result', expected),
      body: fs.createReadStream(file), headers: { 'content-type': 'application/x-git-bundle' } });
    failure = JSON.parse(await readBoundedBody(response, 16384));
  }

  expect(failure).toMatchObject({ code: 'native_checkpoint_parent_mismatch' });
  expect(f.g(['rev-parse', `refs/openchamber/spaces/${ID}/result`]).trim()).toBe(ordinary.result);
  expect(f.g(['for-each-ref', '--format=%(objectname)', `refs/openchamber/spaces/${ID}/checkpoints/`]).trim()).toBe(first.result);
}

it('rejects a valid ordinary bundle with the wrong actual checkpoint parent on the Agent', async () => {
  await assertAgentParent();
});

it('the Agent parent proof fails when promotion ignores the checkpoint parent and passes with it', async () => {
  const f = await transferFixture({ nativeCheckout: true });
  const mutant = await mutationModule(f.host.root, { name: 'Agent checkpoint parent', module: '../agent-server/space-transfer.ts',
    from: 'const checkpoint = expected.parent === undefined ? null : Object.freeze({ start: metadata.start, parent: expected.parent });',
    to: 'const checkpoint = null;' });

  await expect(assertAgentParent(mutant.createAgentSpaceTransfer)).rejects.toMatchObject({ name: 'AssertionError' });
  await assertAgentParent(createAgentSpaceTransfer);
});

it('freezes the native source and parent before awaiting the authenticated peer', async () => {
  const f = await transferFixture({ nativeCheckout: true });
  const arrived = await f.codeIn.bringCodeIn({ ...f.input, mode: 'clean' });
  const input = { ...f.input, source: { ...f.source }, spacePath: arrived.spacePath, parent: arrived.start };
  const upstream = { request: (request) => {
    input.parent = 'HEAD';
    input.source.sessionId = 'ses_changed_after_capture';
    input.spacePath += '-changed';
    return f.upstream.request(request);
  } };

  const receipt = await createCodeOut({ ...f.dependencies, upstream }).snapshotNativeCheckpoint(input);

  expect(receipt).toMatchObject({ parent: arrived.start, association: { spaceId: ID, source: f.source } });
  expect(f.g(['show', '-s', '--format=%P', receipt.result]).trim()).toBe(arrived.start);
});

it.each([
  { change: 'source', code: 'agent_source_mismatch' },
  { change: 'path', code: 'agent_source_mismatch' },
  { change: 'repository', code: 'agent_source_mismatch' },
  { change: 'record', code: 'agent_source_mismatch' },
  { change: 'sidecar', code: 'agent_snapshot_missing' },
])('refuses a changed split $change association before snapshotting', async ({ change, code }) => {
  const f = await transferFixture({ nativeCheckout: true });
  const arrived = await f.codeIn.bringCodeIn({ ...f.input, mode: 'clean' });
  const request = { ...f.input, spacePath: arrived.spacePath, parent: arrived.start };
  switch (change) {
    case 'source': request.source = { kind: 'project', directory: f.projectDirectory }; break;
    case 'path': request.spacePath += '-changed'; break;
    case 'repository': request.repository = f.projectDirectory; break;
    case 'record': createSpaceRecords({ dataDir: f.dependencies.dataDir }).write(ID, {
      repository: f.repo, source: { ...f.source, sessionId: 'ses_changed' }, network: { mode: 'open', domains: [] },
    }); break;
    case 'sidecar': fs.rmSync(path.join(f.dataDir, 'space-transfer', `${ID}.json`)); break;
    default: throw new Error(`Unknown association change: ${change}`);
  }

  await expect(createCodeOut(f.dependencies).snapshotNativeCheckpoint(request)).rejects.toMatchObject({ code });

  expect(f.host.sh(f.local.local(arrived.spacePath), ['for-each-ref', '--format=%(refname)', 'refs/openchamber/result'])).toBe('');
  expect(f.g(['for-each-ref', '--format=%(refname)', `refs/openchamber/spaces/${ID}/checkpoints/`])).toBe('');
});

it.each([
  { pins: 101, metadataBytes: 16384 },
  { pins: 201, metadataBytes: 16384 },
  { pins: 30, metadataBytes: 1536 },
])('removes $pins retained native pins with a bounded cleanup receipt and safe replay', async ({ pins, metadataBytes }) => {
  const f = await transferFixture({ nativeCheckout: true, caps: { metadataBytes } });
  const arrived = await f.codeIn.bringCodeIn({ ...f.input, mode: 'clean' });
  // Existing pins are the input to cleanup; each names its own real commit.
  const refs = [];
  for (let index = 0; index < pins; index++) {
    const commit = f.g(['commit-tree', '--no-gpg-sign', 'HEAD^{tree}', '-p', arrived.start,
      '-m', `Retained checkpoint ${index}`]).trim();
    refs.push(`create refs/openchamber/spaces/${ID}/checkpoints/${commit} ${commit}\n`);
  }
  f.host.sh(f.repo, ['update-ref', '--stdin'], { input: refs.join('') });

  const removed = await f.codeIn.removeSpaceRefs(f.input);

  expect(removed).toEqual({ removed: pins + 1 });
  expect(f.g(['for-each-ref', '--format=%(refname)', `refs/openchamber/spaces/${ID}/`])).toBe('');
  expect(fs.existsSync(path.join(f.dataDir, 'space-transfer', `${ID}.json`))).toBe(false);
  expect(await f.codeIn.removeSpaceRefs(f.input)).toEqual([]);
});
