import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BOT_ISOLATED_PROOF_PROGRAM } from './isolated-stages.js';
import { createIsolatedProofExecutor } from './isolated-proof.js';
import { runCommand } from '../spaces/run-command.js';

// Executes the container's exact program on disposable Linux files. This proves
// snapshot/process semantics and makes no claim about container isolation.
describe.skipIf(process.platform !== 'linux')('isolated proof program', () => {
  let directory; let root; let testSha; let fixSha; let laterSha;
  const env = { ...process.env, GIT_MASTER: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const git = (args) => execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { cwd: directory, env, encoding: 'utf8', windowsHide: true });
  const commit = (message) => {
    git(['add', '.']); git(['-c', 'user.name=Proof fixture', '-c', 'user.email=proof@example.test', 'commit', '-qm', message]);
    return git(['rev-parse', 'HEAD']).trim();
  };
  beforeAll(async () => {
    await fs.mkdir('/tmp/opencode', { recursive: true }); root = await fs.mkdtemp('/tmp/opencode/bot-isolated-proof-'); directory = path.join(root, 'repo'); await fs.mkdir(directory);
    git(['init', '-q']);
    await fs.writeFile(path.join(directory, 'calc.cjs'), 'exports.value = 0;\n'); commit('base');
    await fs.writeFile(path.join(directory, 'regression.test.cjs'), "require('node:assert/strict').equal(require('./calc.cjs').value, 1);\n"); testSha = commit('regression');
    await fs.writeFile(path.join(directory, 'calc.cjs'), 'exports.value = 1;\n'); fixSha = commit('fix');
    await fs.writeFile(path.join(directory, 'calc.cjs'), 'exports.value = 99;\n'); laterSha = commit('later broken head');
  });
  afterAll(async () => { if (root) await fs.rm(root, { recursive: true, force: true }); });
  const run = (patch = {}) => {
    const result = spawnSync(process.execPath, ['-e', BOT_ISOLATED_PROOF_PROGRAM], { env, encoding: 'utf8', timeout: 30_000,
      input: JSON.stringify({ directory, testSha, fixSha, command: process.execPath, args: ['--test', '{files}'], ...patch }),
    });
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout);
  };
  it('runs the recorded test/fix snapshots, leaving the later agent checkout unchanged', () => {
    expect(run()).toMatchObject({ status: 'passed', testSha, fixSha, testExitCode: 1, fixExitCode: 0, args: ['--test', 'regression.test.cjs'] });
    expect(git(['rev-parse', 'HEAD']).trim()).toBe(laterSha);
    expect(git(['status', '--porcelain'])).toBe('');
    expect(git(['worktree', 'list', '--porcelain']).match(/^worktree /gm)).toHaveLength(1);
  });
  it('refuses a still-broken fix and treats missing executables as inconclusive', () => {
    expect(run({ fixSha: laterSha })).toMatchObject({ status: 'failed', testExitCode: 1, fixExitCode: 1 });
    expect(run({ command: path.join(root, 'missing') })).toMatchObject({ status: 'inconclusive', testExitCode: null, fixExitCode: null });
  });
  it('executes the admitted source directly and returns its exact associated proof', async () => {
    const source = { spaceId: 'abcdef123456', directory };
    const execute = createIsolatedProofExecutor({ exec: async (spaceId, argv, options) => {
      expect(spaceId).toBe(source.spaceId);
      expect(argv.slice(0, 6)).toEqual(['/usr/bin/timeout', '-s', 'KILL', '300', '/usr/local/bin/node', '-e']);
      expect(options).toMatchObject({ timeoutMs: 330_000, maxOutputBytes: 128 * 1024, killTree: true });
      // Local process stand-in for manager.exec, not evidence of Space isolation.
      return runCommand(argv[0], [...argv.slice(1, 4), process.execPath, ...argv.slice(5)], { ...options, env });
    } });
    const input = { directory: '/unused/host/checkout', testSha, fixSha, command: process.execPath, args: ['--test', '{files}'] };
    expect(await execute(source, input)).toEqual({
      status: 'passed', testSha, fixSha, command: process.execPath,
      args: ['--test', 'regression.test.cjs'], testExitCode: 1, fixExitCode: 0,
    });
  });
});

const source = { spaceId: 'abcdef123456', directory: '/spaces/abcdef123456/project' };
const candidate = { testSha: 'a'.repeat(40), fixSha: 'b'.repeat(40), command: 'node', args: ['--test', '{files}'] };

it.each(['before', 'during', 'after'])('preserves cancellation %s isolated proof execution', async (phase) => {
  const controller = new AbortController();
  const reason = new Error('Proof cancelled');
  let calls = 0;
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  const execute = createIsolatedProofExecutor({ exec: async (_spaceId, _argv, { signal }) => {
    calls++;
    started();
    if (phase === 'during') {
      // The real manager boundary must receive the caller's abort signal.
      expect(signal).toBe(controller.signal);
      return new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });
    }
    controller.abort(reason);
    return { code: 0, stdout: 'unreadable output after cancellation' };
  } });
  if (phase === 'before') controller.abort(reason);
  const result = execute(source, candidate, { signal: controller.signal });
  const rejected = expect(result).rejects.toBe(reason);
  if (phase === 'during') { await ready; controller.abort(reason); }
  await rejected;
  expect(calls).toBe(phase === 'before' ? 0 : 1);
});

it.each(['testSha', 'fixSha', 'command'])('rejects an isolated proof with a different %s', async (field) => {
  const execute = createIsolatedProofExecutor({ exec: async () => ({ code: 0, stdout: JSON.stringify({
    ...candidate, status: 'passed', testExitCode: 1, fixExitCode: 0, [field]: 'different',
  }) }) });
  await expect(execute(source, candidate)).rejects.toMatchObject({ code: 'BOT_ISOLATED_PROOF_MISMATCH' });
});

it.each([
  { result: { code: 1, stdout: '' }, error: { code: 'BOT_ISOLATED_PROOF_FAILED' } },
  { result: { code: 0, stdout: 'invalid JSON' }, error: { name: 'SyntaxError' } },
  { result: { code: 0, stdout: '{}' }, error: { name: 'ZodError' } },
])('preserves the failure for $result', async ({ result, error }) => {
  const execute = createIsolatedProofExecutor({ exec: async () => result });
  await expect(execute(source, candidate)).rejects.toMatchObject(error);
});
