import { afterEach, expect, it } from 'vitest';
import { removeTestHosts } from '../spaces/code-in-bait.js';
import { botGit } from './production-git.js';
import { cleanupNativeCorrections, mutationModule, SPACE_ID } from './native-work-correction.test-support.js';
import { nativeProofFixture } from './native-work-proof.test-support.js';

afterEach(async () => { await cleanupNativeCorrections(); removeTestHosts(); });

it.each(['pr', 'merge'])('proves the associated calculator regression and fix for current %s work in its captured Space', async (access) => {
  const f = await nativeProofFixture({ access });
  const primary = f.primaryState();

  const result = await f.buildProof()(f.sessionId);

  expect(result).toMatchObject({
    resultSha: f.fixSha, association: { spaceId: SPACE_ID, source: f.state.placement.source },
    execution: f.state.placement.capture, configuration: f.state.bot.proof,
    snapshot: { headSha: f.fixSha, testSha: f.testSha, fixSha: f.fixSha, testFiles: ['calc.test.cjs'] },
    proof: { status: 'passed', testSha: f.testSha, fixSha: f.fixSha, command: process.execPath,
      args: ['--test', 'calc.test.cjs'], testExitCode: 1, fixExitCode: 0 },
  });
  expect(f.observations()).toEqual([
    { head: f.testSha, value: -1, directory: expect.stringMatching(/^\/tmp\/openchamber-bot-proof-[^/]+\/test$/) },
    { head: f.fixSha, value: 5, directory: expect.stringMatching(/^\/tmp\/openchamber-bot-proof-[^/]+\/fix$/) },
  ]);
  expect(f.proofState.executions).toBe(1);
  expect(await botGit(f.checkout.directory, ['rev-parse', 'HEAD'])).toBe(`${f.fixSha}\n`);
  expect(f.insideGit(['status', '--porcelain'])).toBe('');
  expect(f.insideGit(['worktree', 'list', '--porcelain']).match(/^worktree /gm)).toHaveLength(1);
  expect(f.primaryState()).toEqual(primary);
});

it.each(['unconfigured', 'checkpoints'])('returns legacy explicit absence for missing %s without running a command', async (missing) => {
  const f = await nativeProofFixture({ checkpoints: missing !== 'checkpoints' });
  if (missing === 'unconfigured') delete f.state.bot.proof;

  const result = await f.buildProof()(f.sessionId);

  expect(result.proof).toEqual({ status: 'absent', reason: missing === 'unconfigured'
    ? 'No server proof command configured' : 'The server did not observe separate regression and fix commits with test files' });
  expect(f.proofState.executions).toBe(0);
  expect(f.observations()).toEqual([]);
});

it('keeps an unavailable configured executable inconclusive without executing on the host', async () => {
  const f = await nativeProofFixture();
  f.state.bot.proof.command = '/unavailable/calculator-proof';

  const result = await f.buildProof()(f.sessionId);

  expect(result.proof).toMatchObject({ status: 'inconclusive', command: '/unavailable/calculator-proof',
    testExitCode: null, fixExitCode: null });
  expect(f.proofState.executions).toBe(1);
  expect(f.observations()).toEqual([]);
});

it.each(['head', 'configuration', 'binding', 'grant'])('refuses a changed %s after correction before starting proof', async (change) => {
  const f = await nativeProofFixture();
  const corrected = await f.build()(f.sessionId);
  switch (change) {
    case 'head': await botGit(f.checkout.directory, ['commit', '--allow-empty', '-m', 'Later checkout']); break;
    case 'configuration': f.proofState.afterVerify = async () => { f.state.bot.proof.args = ['--test', 'another.test.cjs']; }; break;
    case 'binding': f.state.placement = { ...f.state.placement,
      capture: { ...f.state.placement.capture, spaceId: 'ff'.repeat(6) } }; break;
    case 'grant': f.gatekeeper.readPolicy = async () => ({ grants: [] }); break;
    default: throw new Error(`Unexpected proof fixture change: ${change}`);
  }

  await expect(f.buildProof(undefined, async () => corrected)(f.sessionId)).rejects.toMatchObject({
    code: { head: 'BOT_GIT_HEAD_CHANGED', configuration: 'BOT_NATIVE_PROOF_CHANGED',
      binding: 'BOT_WORK_SCOPE_MISMATCH', grant: 'BOT_WORK_SPACE_UNAVAILABLE' }[change],
  });

  expect(f.proofState.executions).toBe(0);
  expect(f.observations()).toEqual([]);
});

it.each(['grant', 'access', 'configuration', 'head'])('does not return passed evidence after %s changes during admitted proof', async (change) => {
  const f = await nativeProofFixture();
  f.proofState.afterExec = async () => {
    switch (change) {
      case 'grant': f.gatekeeper.readPolicy = async () => ({ grants: [] }); break;
      case 'access': f.state.bot.projects = {}; break;
      case 'configuration': f.state.bot.proof.command = '/unavailable/reconfigured-proof'; break;
      case 'head': await botGit(f.checkout.directory, ['commit', '--allow-empty', '-m', 'Later checkout']); break;
      default: throw new Error(`Unexpected proof fixture change: ${change}`);
    }
  };

  await expect(f.buildProof()(f.sessionId)).rejects.toMatchObject({
    code: { grant: 'BOT_WORK_SPACE_UNAVAILABLE', access: 'BOT_PROJECT_ACCESS_REQUIRED',
      configuration: 'BOT_NATIVE_PROOF_CHANGED', head: 'BOT_GIT_HEAD_CHANGED' }[change],
  });

  expect(f.observations().map(({ head, value }) => ({ head, value }))).toEqual([
    { head: f.testSha, value: -1 }, { head: f.fixSha, value: 5 },
  ]);
});

it('refuses an unavailable Space without starting a host proof', async () => {
  const f = await nativeProofFixture();
  f.proofState.ready = false;

  await expect(f.buildProof()(f.sessionId)).rejects.toMatchObject({ code: 'BOT_ISOLATION_UNAVAILABLE' });

  expect(f.proofState.executions).toBe(0);
  expect(f.observations()).toEqual([]);
});

function mismatchReply(f) {
  const execute = f.proofHost.manager.exec;
  f.proofHost.manager.exec = async (spaceId, argv, options) => {
    const result = await execute(spaceId, argv, options);
    return { ...result, stdout: JSON.stringify({ ...JSON.parse(result.stdout), args: ['--test', 'other.test.cjs'] }) };
  };
}

it('refuses a completed proof reply associated with another configured argument list', async () => {
  const f = await nativeProofFixture();
  mismatchReply(f);

  await expect(f.buildProof()(f.sessionId)).rejects.toMatchObject({ code: 'BOT_ISOLATED_PROOF_MISMATCH' });

  expect(f.observations().map(({ head }) => head)).toEqual([f.testSha, f.fixSha]);
});

it.each([
  { name: 'snapshot association',
    from: "if (snapshot.headSha !== correction.resultSha || JSON.stringify(snapshot) !== JSON.stringify(correction.snapshot)) {\n        refuse('BOT_GIT_HEAD_CHANGED');\n      }",
    to: 'void snapshot;', change: 'head' },
  { name: 'current configuration', from: "if (JSON.stringify(await captureCurrent(sessionId)) !== JSON.stringify(captured)) refuse('BOT_NATIVE_PROOF_CHANGED');",
    to: 'await captureCurrent(sessionId);', change: 'configuration' },
  { name: 'final Space admission', from: 'await inspect();\n        await admitSpace();', to: 'await inspect();', change: 'grant' },
  { name: 'configured argument association',
    from: "if (JSON.stringify(proof.args) !== JSON.stringify(args)) refuse('BOT_ISOLATED_PROOF_MISMATCH');",
    to: 'void args;', change: 'arguments' },
])('the ordinary $name assertion fails in a disposable module copy', async (mutation) => {
  const f = await nativeProofFixture();
  const { createNativeWorkProof: mutant } = await mutationModule(f.host.root, {
    ...mutation, module: './native-work-proof.ts',
  });
  const probe = async (fixture, factory) => {
    if (mutation.change === 'arguments') mismatchReply(fixture);
    fixture.proofState.afterExec = async () => {
      switch (mutation.change) {
        case 'head': await botGit(fixture.checkout.directory, ['commit', '--allow-empty', '-m', 'Later checkout']); break;
        case 'configuration': fixture.state.bot.proof.args = ['--test', 'another.test.cjs']; break;
        case 'grant': fixture.gatekeeper.readPolicy = async () => ({ grants: [] }); break;
        case 'arguments': break;
        default: throw new Error(`Unexpected sensitivity case: ${mutation.change}`);
      }
    };
    await expect(fixture.buildProof(factory)(fixture.sessionId)).rejects.toMatchObject({
      code: { head: 'BOT_GIT_HEAD_CHANGED', configuration: 'BOT_NATIVE_PROOF_CHANGED',
        grant: 'BOT_WORK_SPACE_UNAVAILABLE', arguments: 'BOT_ISOLATED_PROOF_MISMATCH' }[mutation.change],
    });
  };

  await expect(probe(f, mutant)).rejects.toMatchObject({ name: 'AssertionError' });
  const keeper = await nativeProofFixture();
  await probe(keeper);
});
