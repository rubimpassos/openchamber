import fs from 'node:fs';
import path from 'node:path';
import { fixture } from './host-split.test-support.js';
import { cleanups } from '../agent-server/bot-service-main.test-support.js';
import { registerSpaceTransferRoutes } from '../agent-server/space-transfer-routes.js';
import { createNativeBotTransferSourceResolver } from './native-transfer-source.js';
import { createTestHost, createLocalPlace } from '../spaces/code-in-bait.js';
import { createSpaceCodeTransfer } from '../spaces/host-code-transfer.js';
import { createSpaceJourney } from '../spaces/journey.js';
import { createSpaceRecords } from '../spaces/space-records.js';
import { createSpaceManager } from '../spaces/manager.js';
import { createMemoryPlace } from '../spaces/places/memory-place.js';
import { createPlaceRegistry } from '../spaces/places/registry.js';
import { spaceProjectPath } from '../spaces/layout.js';
import { botGit } from './production-git.js';
import { runCommand } from '../spaces/run-command.js';

/** Real composed split owner, authenticated Agent Git/transfer and journey, with a local Space exec peer. */
export async function splitCheckpointHostFixture({ access = 'pr' } = {}) {
  const f = await fixture({ nativeCheckout: true, withWorkInbox: true });
  f.bot.projects[f.project.id] = access;
  await f.updateBot((bot) => ({ ...bot, projects: f.bot.projects }));
  const host = createTestHost();
  const local = createLocalPlace(host, 'receive', f.space.id, { codeOut: true });
  registerSpaceTransferRoutes(f.agentApp, { agent: true, ...f.deps,
    environment: host.environment,
    resolveNativeTransferSource: createNativeBotTransferSourceResolver(f.deps) });
  const transfer = createSpaceCodeTransfer({ upstream: f.upstream, dataDir: f.dataDir,
    git: host.git, place: local.place, environment: host.environment });
  const records = createSpaceRecords({ dataDir: f.dataDir });
  const place = createMemoryPlace();
  const places = createPlaceRegistry([place]);
  const manager = createSpaceManager({ registry: places, locate: async () => place.id });
  cleanups.push(() => place.remove(f.space.id));
  const currentHost = f.getSpacesHost();
  const allocate = currentHost.journey.createBotSpace;
  let retained;
  const counters = { snapshots: 0, ordinary: 0, proofs: 0, afterSnapshot: async (result) => result };
  currentHost.journey.createBotSpace = async (input, capture) => {
    fs.writeFileSync(path.join(capture.sourceDirectory, 'calculator.cjs'), 'module.exports = (a, b) => a - b;\n');
    await botGit(capture.sourceDirectory, ['add', 'calculator.cjs']);
    await botGit(capture.sourceDirectory, ['commit', '--no-gpg-sign', '-m', 'Calculator start']);
    f.space.directory = spaceProjectPath(f.space.id, capture.sourceDirectory);
    const space = await allocate(input, capture);
    await manager.createSpace({ placeId: place.id, id: space.id, projectDirectory: f.project.path, name: 'Split correction' });
    records.write(space.id, { placeId: place.id, repository: capture.sourceDirectory, source: capture.source,
      network: { mode: 'open', domains: [] }, grants: [{ kind: 'custom', id: 'catalog', provider: 'catalog' }] });
    retained = { repository: capture.sourceDirectory, source: capture.source, spaceId: space.id };
    const arrived = await transfer.codeIn.bringCodeIn({ ...retained, mode: 'clean' });
    records.update(space.id, { spacePath: arrived.spacePath, base: arrived.base });
    return space;
  };
  const journey = createSpaceJourney({ manager, places, records, codeIn: transfer.codeIn,
    codeOut: { ...transfer.codeOut, bringCodeOut: async (input) => {
      counters.ordinary++;
      return transfer.codeOut.bringCodeOut(input);
    } },
    gatekeeper: { readPolicy: async () => ({ grants: ['catalog'] }) },
    spaceOpenCode: {}, serverInside: {}, restartOpenCodeInside: async () => {},
    listProjectDirectories: async () => f.projects.map((project) => project.path), logger: { warn: () => {} } });
  currentHost.journey.exportNativeResult = journey.exportNativeResult;
  currentHost.journey.snapshotNativeCheckpoint = async (input) => {
    counters.snapshots++;
    return counters.afterSnapshot(await journey.snapshotNativeCheckpoint(input));
  };
  const { outcome } = await f.start({ prompt: 'Correct the calculator', title: 'Calculator' });
  await f.host.start();
  await f.host.splitMain.drain();
  const { value: root, error } = await outcome;
  if (error) throw error;
  const binding = await f.work.read(root.sessionId);
  const inside = local.local(binding.directory);
  const observationsFile = path.join(host.root, 'split-proof-observations.jsonl');
  currentHost.manager.exec = async (id, argv, options) => {
    const input = JSON.parse(options.stdin);
    if (id !== f.space.id || input.directory !== binding.directory) {
      throw new Error('Proof must use the captured Space and execution directory');
    }
    counters.proofs++;
    return runCommand(argv[0], [...argv.slice(1, 4), process.execPath, ...argv.slice(5)], {
      ...options, stdin: JSON.stringify({ ...input, directory: inside }),
      env: { ...host.environment, GIT_MASTER: '1', BOT_NATIVE_PROOF_OBSERVATIONS: observationsFile },
    });
  };
  const write = (file, value) => fs.writeFileSync(path.join(inside, file), value);
  const run = () => runCommand(process.execPath, [path.join(inside, 'calculator.test.cjs')],
    { cwd: inside, timeoutMs: 5000, maxOutputBytes: 8192 });
  const checkpoint = (phase) => f.host.checkpointNativeWork(root.sessionId, phase);
  const ledgerFile = path.join(f.dataDir, 'bots/native-work-correction');
  return { ...f, root, binding, inside, write, run, checkpoint, counters, ledgerFile, currentHost,
    observations: () => fs.existsSync(observationsFile)
      ? fs.readFileSync(observationsFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [],
    sourceDirectory: retained.repository,
    git: (args) => botGit(retained.repository, args),
    get results() { return f.results; } };
}
