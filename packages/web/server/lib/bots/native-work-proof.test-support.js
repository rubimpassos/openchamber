import fs from 'node:fs';
import path from 'node:path';
import { runCommand } from '../spaces/run-command.js';
import { createNativeWorkProof } from './native-work-proof.js';
import { nativeCorrectionFixture, SPACE_ID } from './native-work-correction.test-support.js';

/** Local exec peer for the captured Space; this fixture does not establish container isolation. */
export async function nativeProofFixture({ checkpoints = true, access = 'pr' } = {}) {
  const f = await nativeCorrectionFixture(access);
  const observations = path.join(f.host.root, 'proof-observations.jsonl');
  const commit = (file, contents, message) => {
    fs.writeFileSync(path.join(f.inside, file), contents);
    f.insideGit(['add', file]);
    f.insideGit(['-c', 'commit.gpgsign=false', 'commit', '-m', message]);
    return f.insideGit(['rev-parse', 'HEAD']).trim();
  };
  commit('calc.cjs', 'exports.sum = (left, right) => left - right;\n', 'Calculator base');
  const testSha = checkpoints ? commit('calc.test.cjs', `
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { sum } = require('./calc.cjs');
const value = sum(2, 3);
const head = execFileSync('/usr/bin/git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
fs.appendFileSync(process.env.BOT_NATIVE_PROOF_OBSERVATIONS, JSON.stringify({ head, value, directory: process.cwd() }) + '\\n');
require('node:assert/strict').equal(value, 5);
`, 'Calculator regression') : null;
  const fixSha = commit('calc.cjs', 'exports.sum = (left, right) => left + right;\n', 'Calculator fix');
  f.state.bot.proof = { command: process.execPath, args: ['--test', '{files}'] };
  const state = {
    executions: 0, ready: true, afterExec: async () => {}, afterVerify: async () => {},
  };
  const host = {
    journey: { listSpaces: f.journey.listSpaces },
    manager: {
      verify: async (id) => { const result = await f.manager.verify(id); await state.afterVerify(); return result; },
      exec: async (id, argv, options) => {
        if (id !== SPACE_ID) throw new Error('Proof reached another Space');
        const input = JSON.parse(options.stdin);
        if (input.directory !== f.state.placement.capture.directory) throw new Error('Proof reached another directory');
        state.executions++;
        const result = await runCommand(argv[0], [...argv.slice(1, 4), process.execPath, ...argv.slice(5)], {
          ...options, stdin: JSON.stringify({ ...input, directory: f.inside }),
          env: { ...f.host.environment, GIT_MASTER: '1', BOT_NATIVE_PROOF_OBSERVATIONS: observations },
        });
        await state.afterExec();
        return result;
      },
    },
  };
  const correction = f.build();
  const admission = { readSettings: f.admission.readSettings, withCurrent: (id, operation) =>
    f.admission.withCurrent(id, (current) => operation({ ...current, proof: current.bot.proof })) };
  const build = (factory = createNativeWorkProof, correct = correction) => factory({
    correct, admission, checkouts: f.checkouts, getSpacesHost: () => state.ready ? host : null,
  });
  return { ...f, commit, testSha, fixSha, proofState: state, proofHost: host, buildProof: build,
    observations: () => fs.existsSync(observations)
      ? fs.readFileSync(observations, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [] };
}
