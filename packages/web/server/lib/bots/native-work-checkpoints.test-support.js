import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createCodeOut } from '../spaces/code-out.js';
import { createNativeWorkCorrection } from './native-work-correction.js';
import { nativeCorrectionFixture } from './native-work-correction.test-support.js';

export const regression = 'import assert from "node:assert/strict";\nimport { value } from "./value.js";\nassert.equal(value, 5);\n';
export const fixed = 'export const value = 2 + 3;\n';

/** Controlled bounded export peer only. It does not mount a Space transport. */
export async function checkpointFixture() {
  const f = await nativeCorrectionFixture();
  const state = { requests: [], before: async () => {}, after: async (result) => result,
    parent: (request) => request.parentSha };
  const exportCheckpoint = async (request) => {
    state.requests.push(structuredClone(request));
    await state.before(request);
    const index = path.join(f.host.root, 'checkpoint-index');
    const git = (args) => {
      const result = spawnSync('git', ['-C', f.inside, ...args], {
        env: { ...f.host.environment, GIT_INDEX_FILE: index }, encoding: 'utf8',
        timeout: 5_000, maxBuffer: 1024 * 1024,
      });
      if (result.status !== 0) throw new Error(`Checkpoint fixture Git failed: ${result.stderr}`);
      return result.stdout.trim();
    };
    let resultSha;
    try {
      git(['read-tree', 'HEAD']);
      git(['add', '--all']);
      const tree = git(['write-tree']);
      resultSha = git(['-c', 'commit.gpgsign=false', 'commit-tree', tree, '-p', state.parent(request),
        '-m', `Calculator ${request.phase}`]);
    } finally { fs.rmSync(index, { force: true }); }
    const codeOut = createCodeOut({ git: f.host.git, place: null, temporaryDirectory: f.host.root,
      resultSource: async ({ g, directory }) => {
        const quarantine = path.join(directory, 'checkpoint.git');
        await g.output(directory, ['init', '--quiet', '--bare', '--template=', quarantine]);
        await g.output(quarantine, ['-c', 'protocol.file.allow=always', 'fetch', '--quiet', '--no-tags',
          '--no-recurse-submodules', f.inside, resultSha], { timeoutMs: 5_000, maxOutputBytes: 1024 * 1024 });
        await g.output(quarantine, ['update-ref', 'refs/openchamber/result', resultSha]);
        return { quarantine, result: resultSha, unmerged: { count: 0, paths: [] } };
      } });
    const summary = await codeOut.bringCodeOut({ repository: request.sourceDirectory, spaceId: request.spaceId,
      spacePath: request.spacePath, timeoutMs: 10_000, maxTransferBytes: 1024 * 1024,
      maxChangedBytes: 64 * 1024, maxChangedEntries: 32 });
    return state.after({ ...summary, association: { spaceId: request.spaceId, source: request.source } });
  };
  const build = (factory = createNativeWorkCorrection, port = exportCheckpoint) => factory({
    dataDir: f.dataDir, admission: f.admission, checkouts: f.checkouts,
    exportResult: f.journey.exportNativeResult, exportCheckpoint: port,
  });
  const write = (name, contents) => fs.writeFileSync(path.join(f.inside, name), contents);
  const correctionFile = () => {
    const directory = path.join(f.dataDir, 'bots/native-work-correction');
    return path.join(directory, fs.readdirSync(directory).find((name) => /^[a-f0-9]{64}\.json$/.test(name)));
  };
  return { ...f, checkpointState: state, exportCheckpoint, build, write, correctionFile,
    readRecord: () => JSON.parse(fs.readFileSync(correctionFile(), 'utf8')) };
}
