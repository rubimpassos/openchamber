import fs from 'node:fs';
import path from 'node:path';
import { runCommand } from '../spaces/run-command.js';
import { createBotsConfig } from './config.js';
import { createHostFixture } from './host.test-support.js';
import { nativeCorrectionFixture, SPACE_ID } from './native-work-correction.test-support.js';

export const calculatorRegression = `
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { value } from './value.js';
const head = execFileSync('/usr/bin/git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
fs.appendFileSync(process.env.BOT_NATIVE_PROOF_OBSERVATIONS, JSON.stringify({ head, value }) + '\\n');
assert.equal(value, 2 + 3);
`;
export const calculatorFix = 'export const value = 2 + 3;\n';

/** Real host, ledger, journey and Code Out; only the Space process runs in local disposable Git. */
export async function nativeCheckpointHostFixture() {
  const f = await nativeCorrectionFixture();
  const observations = path.join(f.host.root, 'checkpoint-proof.jsonl');
  const state = { snapshots: 0, proofs: 0, available: true, afterSnapshot: async (result) => result };
  const spacesHost = {
    journey: { ...f.journey, snapshotNativeCheckpoint: async (capture) => {
      state.snapshots++;
      return state.afterSnapshot(await f.journey.snapshotNativeCheckpoint(capture));
    } },
    manager: { ...f.manager, exec: async (id, argv, options) => {
      const input = JSON.parse(options.stdin);
      if (id !== SPACE_ID || input.directory !== f.state.placement.capture.directory) {
        throw new Error('Proof must use the captured Space and directory');
      }
      state.proofs++;
      return runCommand(argv[0], [...argv.slice(1, 4), process.execPath, ...argv.slice(5)], {
        ...options, stdin: JSON.stringify({ ...input, directory: f.inside }),
        env: { ...f.host.environment, GIT_MASTER: '1', BOT_NATIVE_PROOF_OBSERVATIONS: observations },
      });
    } },
  };
  const composition = await createHostFixture({
    repositoryFixture: { root: f.host.root, dataDir: f.dataDir, project: f.project },
    getSpacesHost: () => state.available ? spacesHost : null,
    fetchImpl: async () => { throw new Error('No provider access is allowed'); },
  });
  const config = createBotsConfig({ dataDir: f.dataDir, projectConfigRuntime: composition.projectConfigRuntime });
  const configuration = { command: process.execPath, args: ['--test', '{files}'] };
  await config.createDefinition({ ...f.state.bot, proof: configuration }, 0);
  await composition.host.start();
  const write = (file, contents) => fs.writeFileSync(path.join(f.inside, file), contents);
  const insideState = () => ({
    head: f.insideGit(['rev-parse', 'HEAD']), branch: f.insideGit(['symbolic-ref', 'HEAD']),
    index: fs.readFileSync(path.join(f.inside, '.git/index')),
    status: f.insideGit(['status', '--porcelain=v1', '-z']),
    value: fs.readFileSync(path.join(f.inside, 'value.js')),
    test: fs.readFileSync(path.join(f.inside, 'value.test.js')),
  });
  const editBot = async (change) => {
    const current = await config.readDefinitions([f.project.id]);
    await config.saveDefinitions(current.definitions.map((bot) => ({ ...bot, ...change })), current.revision);
  };
  return { ...f, composition, checkpointState: state, spacesHost, configuration, write, insideState, editBot,
    observations: () => fs.existsSync(observations)
      ? fs.readFileSync(observations, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [] };
}
