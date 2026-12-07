import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { pathToFileURL } from 'node:url';
import { withSourceControlFileLock } from '../source-control/file-lock.js';
import { createTestHost, createLocalPlace } from '../spaces/code-in-bait.js';
import { createSpaceCodeTransfer } from '../spaces/host-code-transfer.js';
import { captureJourneyTransferSource } from '../spaces/journey-transfer-source.js';
import { createSpaceJourney } from '../spaces/journey.js';
import { spaceProjectPath } from '../spaces/layout.js';
import { createSpaceManager } from '../spaces/manager.js';
import { createMemoryPlace } from '../spaces/places/memory-place.js';
import { createPlaceRegistry } from '../spaces/places/registry.js';
import { createSpaceRecords } from '../spaces/space-records.js';
import { botDefinitionSchema } from './config.js';
import { createNativeBotTransferSourceResolver } from './native-transfer-source.js';
import { createNativeWorkCorrection } from './native-work-correction.js';
import { createNativeCheckoutOwner } from './production-worktree-owner.js';
import { createBotWorkSessions } from './work-sessions.js';
import { createBotWorkSpacePlacement } from './work-space-placement.js';

export const SPACE_ID = 'ab12cd34ef56';
const cleanups = [];
export async function cleanupNativeCorrections() {
  for (const cleanup of cleanups.splice(0)) await cleanup();
}

/** Real private owners and Git, with controlled work admission and a local Space exec peer. */
export async function nativeCorrectionFixture(access = 'pr', createJourney = createSpaceJourney, createWork = createBotWorkSessions) {
  const host = createTestHost();
  const directory = path.join(host.root, 'repository');
  const dataDir = path.join(host.root, 'data');
  fs.mkdirSync(directory);
  const git = (args) => host.sh(directory, args);
  git(['init', '--quiet', '--initial-branch=main']);
  git(['config', 'user.name', 'Native correction fixture']);
  git(['config', 'user.email', 'fixture@example.test']);
  git(['config', 'commit.gpgsign', 'false']);
  fs.writeFileSync(path.join(directory, 'value.js'), 'export const value = 1;\n');
  fs.writeFileSync(path.join(directory, 'constant.js'), 'export const operand = 3;\n');
  git(['add', '.']);
  git(['commit', '-m', 'Base']);
  const baseSha = git(['rev-parse', 'HEAD']).trim();
  git(['remote', 'add', 'origin', 'https://example.invalid/native-correction.git']);
  git(['update-ref', 'refs/remotes/origin/main', baseSha]);
  git(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);
  git(['switch', '-c', 'primary-feature']);
  fs.writeFileSync(path.join(directory, 'value.js'), 'primary feature\n');
  git(['add', '.']);
  git(['commit', '-m', 'Primary feature']);
  fs.writeFileSync(path.join(directory, 'value.js'), 'staged primary\n');
  git(['add', 'value.js']);
  fs.writeFileSync(path.join(directory, 'value.js'), 'unstaged primary\n');
  fs.writeFileSync(path.join(directory, 'primary-note'), 'keep primary note\n');
  const project = { id: 'project', path: directory };
  const state = { local: true, projects: [project], exports: 0, placement: null,
    bot: botDefinitionSchema.parse({ id: 'bot', name: 'Bot', mission: 'Correct locally', isolated: true,
      projects: { project: access }, space: { grants: [{ kind: 'login', provider: 'fixture' }] } }),
    afterExport: async (value) => value, beforeExport: async () => {}, beforeBotRead: async () => {},
    beforeCurrent: async () => {}, projectWork: (value) => value, applyDescriptions: 0 };
  const readSettings = () => ({ projects: state.projects });
  const checkouts = createNativeCheckoutOwner(dataDir);
  const local = createLocalPlace(host, 'receive', SPACE_ID, { codeOut: true });
  const transfer = createSpaceCodeTransfer({ git: host.git, place: local.place, dataDir, environment: host.environment,
    resolveNativeTransferSource: createNativeBotTransferSourceResolver({ dataDir, readSettings }) });
  const spaceRecords = createSpaceRecords({ dataDir });
  const place = createMemoryPlace();
  cleanups.push(() => place.remove(SPACE_ID));
  const places = createPlaceRegistry([place]);
  const manager = createSpaceManager({ registry: places, locate: async (id) => spaceRecords.read(id).record?.placeId ?? null });
  let space;
  const spacesHost = {
    journey: {
      createBotSpace: async (input, capture) => {
        await captureJourneyTransferSource({ ...capture, projectDirectory: input.projectDirectory, codeIn: transfer.codeIn });
        const spacePath = spaceProjectPath(SPACE_ID, capture.sourceDirectory);
        space = { id: SPACE_ID, directory: spacePath, projectDirectory: directory,
          state: 'running', purpose: 'general', access: 'granted', accessFailures: [], grants: input.grants };
        await capture.onAllocated(space);
        await manager.createSpace({ placeId: place.id, id: SPACE_ID, projectDirectory: directory, name: 'Native correction' });
        spaceRecords.write(SPACE_ID, { placeId: place.id, repository: capture.sourceDirectory, source: capture.source,
          network: { mode: 'allowlist', domains: [] },
          grants: [{ kind: 'login', id: 'fixture', provider: 'fixture', method: 'fixture' }] });
        const arrived = await transfer.codeIn.bringCodeIn({ repository: capture.sourceDirectory,
          source: capture.source, spaceId: SPACE_ID, mode: 'clean' });
        spaceRecords.update(SPACE_ID, { spacePath: arrived.spacePath, base: arrived.base });
        await transfer.codeIn.sendHistory({ repository: capture.sourceDirectory, source: capture.source,
          spaceId: SPACE_ID, spacePath: arrived.spacePath, base: arrived.base });
        return space;
      },
      listSpaces: async () => [space],
    },
    manager: { verify: async () => [] },
  };
  const placement = createBotWorkSpacePlacement({ dataDir, getSpacesHost: () => spacesHost, nativeCheckouts: checkouts });
  const work = createWork({ dataDir, mainFor: async () => ({ botId: 'bot', directory }),
    readBot: async () => { await state.beforeBotRead(); return state.bot; },
    resolveProject: async () => project, listProjects: async () => state.projects,
    clientFor: () => { throw new Error('No host session execution is allowed'); },
    separated: false, assertStarted: () => {}, spacePlacement: placement });
  const creation = await work.admit({ action: 'session.create', input: { projectId: project.id, prompt: 'Correct the value' },
    callerSessionId: 'ses_main', contextSessionId: 'ses_main' });
  const sessionId = creation.creation.allocation.sessionId;
  const placed = await creation.creation.place({ directory, selection: { model: { providerID: 'fixture', modelID: 'model' } } });
  await creation.creation.allocation.beforeCreate(placed.directory);
  const scope = { rootSessionId: sessionId, botId: state.bot.id, projectId: project.id, hostDirectory: directory };
  state.placement = (await placement.reuse(scope)).binding;
  const request = { project, owner: { kind: 'native-session', botId: state.bot.id, sessionId } };
  const checkout = await checkouts.resolve(request);
  const inside = local.local(placed.directory);
  const insideGit = (args) => host.sh(inside, args);
  const codeOut = { ...transfer.codeOut, describeApplyState: async (input) => {
    state.applyDescriptions++;
    return transfer.codeOut.describeApplyState(input);
  }, bringCodeOut: async (input) => {
    state.exports++;
    await state.beforeExport();
    const result = await transfer.codeOut.bringCodeOut(input);
    state.exported = result;
    return state.afterExport(result);
  } };
  const gatekeeper = { readPolicy: async () => ({ grants: ['fixture'] }) };
  const journey = createJourney({ manager, places, gatekeeper, records: spaceRecords, codeIn: transfer.codeIn, codeOut,
    spaceOpenCode: {}, serverInside: {}, restartOpenCodeInside: async () => {},
    listProjectDirectories: async () => state.projects.map((project) => project.path), logger: { warn: () => {} } });
  const admission = { readSettings, withCurrent: (id, operation) =>
    withSourceControlFileLock(path.join(dataDir, 'work-admission.lock'), async () => {
      await state.beforeCurrent();
      const binding = await work.read(id);
      if (!binding) throw new Error('No recorded native work root');
      return operation({ local: state.local, bot: state.bot, work: state.projectWork(binding), placement: state.placement });
    }) };
  const build = (factory = createNativeWorkCorrection) => factory({ dataDir, checkouts, admission, exportResult: journey.exportNativeResult });
  const primaryState = () => ({ head: git(['rev-parse', 'HEAD']), status: git(['status', '--porcelain=v1', '-z']),
    index: fs.readFileSync(path.join(directory, '.git/index')),
    value: fs.readFileSync(path.join(directory, 'value.js')), note: fs.readFileSync(path.join(directory, 'primary-note')) });
  return { host, directory, dataDir, project, state, baseSha, checkout, request, inside, insideGit, work, admission,
    sessionId, scope, placement, build, checkouts, primaryState, journey, place, spaceRecords, gatekeeper, manager,
    allocation: creation.creation.allocation };
}

/** Sensitivity runs alter one disposable owner copy, retaining real downstream owners. */
export async function mutationModule(directory, mutation) {
  const url = new URL(mutation.module ?? './native-work-correction.ts', import.meta.url);
  const source = fs.readFileSync(url, 'utf8');
  if (!source.includes(mutation.from)) throw new Error(`Mutation target missing: ${mutation.name}`);
  const changed = source.replace(mutation.from, mutation.to);
  if (changed === source) throw new Error(`Mutation did not change the operation: ${mutation.name}`);
  const emitted = stripTypeScriptTypes(changed, { mode: 'strip' }).replace(/from (['"])([^'"]+)\1/g, (_match, _quote, specifier) => {
    const dependency = specifier.startsWith('.') ? new URL(specifier, url) : null;
    const resolved = dependency ? fs.existsSync(dependency) ? dependency.href
      : dependency.href.replace(/\.js$/, '.ts') : import.meta.resolve(specifier);
    return `from ${JSON.stringify(resolved)}`;
  });
  const file = path.join(directory, 'correction-mutant.mjs');
  fs.writeFileSync(file, emitted);
  return import(/* @vite-ignore */ pathToFileURL(file).href);
}
