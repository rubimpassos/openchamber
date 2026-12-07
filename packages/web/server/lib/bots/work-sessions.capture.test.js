import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, expect, it } from 'vitest';
import { botDefinitionSchema } from './config.js';
import { createBotWorkSessions } from './work-sessions.js';
import { createBotWorkSpacePlacement } from './work-space-placement.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { withSourceControlFileLock } from '../source-control/file-lock.js';
import { mutationModule } from './native-work-correction.test-support.js';

const roots = [];
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });

async function fixture() {
  const dataDir = await fs.mkdtemp('/tmp/opencode/work-capture-');
  roots.push(dataDir);
  const project = { id: 'project', path: path.join(dataDir, 'project') };
  const sessionId = 'ses_work';
  const main = { projectId: project.id, capture: { botId: 'bot', title: 'Bot',
    session: { sessionId: 'ses_main', createdAt: 1 },
    selection: { providerID: 'main-provider', modelID: 'model', agent: 'build' } } };
  const binding = { sessionId, directory: '/spaces/abcdef123456/project', botId: 'bot',
    projectId: project.id, mainSessionId: 'ses_main', parentSessionId: 'ses_main', role: 'work',
    space: { rootSessionId: sessionId, hostDirectory: project.path, spaceId: 'abcdef123456' } };
  const source = { kind: 'native-bot-checkout', projectDirectory: project.path,
    projectId: project.id, botId: 'bot', sessionId };
  const placement = { version: 1, state: 'ready', rootSessionId: sessionId, botId: 'bot',
    projectId: project.id, hostDirectory: project.path, providerID: 'fixture', main, source,
    sourceDirectory: path.join(dataDir, 'native-checkout'),
    capture: { spaceId: binding.space.spaceId, directory: binding.directory } };
  const state = {
    bot: botDefinitionSchema.parse({ id: 'bot', name: 'Bot', mission: 'Correct work',
      isolated: true, projects: { project: 'pr' } }),
    projects: [project], currentMain: { botId: 'bot', directory: path.join(dataDir, 'main') },
    session: { id: sessionId, location: { directory: binding.directory }, time: {} },
    spaces: [{ id: binding.space.spaceId, directory: binding.directory, projectDirectory: project.path,
      purpose: 'general', state: 'running', access: 'granted', accessFailures: [],
      grants: [{ provider: 'fixture' }] }],
    violations: [], available: true, requests: [], beforeRead: async () => {},
  };
  const fileFor = (name, key) => path.join(dataDir, 'bots', name, `${digestMutationInput(key)}.json`);
  const write = async (name, key, value) => {
    const file = fileFor(name, key);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(value));
  };
  await write('work-sessions', { sessionId }, binding);
  await write('work-space-placement', { rootSessionId: sessionId }, placement);
  const host = {
    journey: { listSpaces: async () => state.spaces },
    manager: { verify: async () => state.violations },
    dispatcher: { requestInside: async (spaceId, input) => {
      state.requests.push({ spaceId, ...input });
      await state.beforeRead();
      const response = Readable.from([Buffer.from(JSON.stringify({ data: state.session }))]);
      response.statusCode = 200;
      response.complete = true;
      return response;
    } },
  };
  const spacePlacement = createBotWorkSpacePlacement({ dataDir,
    getSpacesHost: () => state.available ? host : null,
    nativeCheckouts: { create: async () => { throw new Error('Capture must not create a checkout'); },
      resolve: async () => { throw new Error('An admitted adoption intent need not resolve ready'); } } });
  const options = { dataDir, separated: true, assertStarted: () => {}, spacePlacement,
    mainFor: async () => state.currentMain, readBot: async () => state.bot,
    listProjects: async () => state.projects,
    resolveProject: async () => { throw new Error('Capture must use the current registry'); },
    clientFor: () => { throw new Error('Capture must not use a local client'); } };
  const expected = { project, owner: { kind: 'native-session', botId: 'bot', sessionId },
    sourceDirectory: placement.sourceDirectory, spacePath: binding.directory,
    association: { spaceId: binding.space.spaceId, source } };
  return { dataDir, project, sessionId, binding, placement, state, options, expected, fileFor, write,
    work: createBotWorkSessions(options) };
}

it.each(['pr', 'merge'])('captures the exact durable native authority with %s access without checkout resolution', async (access) => {
  const f = await fixture();
  f.state.bot.projects.project = access;
  f.state.projects = [{ ...f.project, label: 'Registered project', icon: 'folder' }];

  expect(await f.work.captureCurrent(f.sessionId)).toEqual(f.expected);
  expect(f.state.requests.map(({ spaceId, method, path: route }) => ({ spaceId, method, route })))
    .toEqual([{ spaceId: f.binding.space.spaceId, method: 'GET', route: `/api/session/${f.sessionId}` }]);
});

async function assertProofCapture(f, configuration) {
  f.state.bot = { ...f.state.bot, proof: { command: 'old-test', args: ['old-suite'] } };
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.state.beforeRead = async () => { entered.resolve(); await release.promise; };
  const pending = f.work.captureProofCurrent(f.sessionId);
  await Promise.race([entered.promise, pending]);
  f.state.bot = { ...f.state.bot, proof: configuration ?? undefined };
  release.resolve();
  const captured = await pending;
  const expected = { capture: f.expected, configuration: structuredClone(configuration), providerID: 'fixture' };
  expect(captured).toEqual(expected);

  if (f.state.bot.proof) f.state.bot.proof.args.push('later-change');
  expect(captured).toEqual(expected);
  expect(f.state.requests.map(({ method, path: route }) => ({ method, route })))
    .toEqual([{ method: 'GET', route: `/api/session/${f.sessionId}` }]);
}

it.each([null, { command: 'space-test', args: ['new-suite', '{files}'] }])(
  'captures the freshly admitted proof configuration %j after asynchronous root verification', async (configuration) => {
    await assertProofCapture(await fixture(), configuration);
  });

it('captures absent proof configuration as null with the captured Space provider', async () => {
  const f = await fixture();

  expect(await f.work.captureProofCurrent(f.sessionId))
    .toEqual({ capture: f.expected, configuration: null, providerID: 'fixture' });
});

it.each([
  ['unknown root', (f) => { f.sessionId = 'ses_unknown'; }],
  ['auxiliary', (f) => { f.binding.role = 'auxiliary'; }],
  ['different root', (f) => { f.binding.space.rootSessionId = 'ses_other'; }],
  ['different main parent', (f) => { f.binding.parentSessionId = 'ses_other'; }],
  ['historical main', (f) => { f.state.currentMain = null; }],
  ['wrong main bot', (f) => { f.state.currentMain.botId = 'other'; }],
  ['disabled Bot', (f) => { f.state.bot.enabled = false; }],
  ['revoked grant', (f) => { f.state.bot.projects = {}; }],
  ['read grant', (f) => { f.state.bot.projects.project = 'read'; }],
  ['changed isolation', (f) => { f.state.bot.isolated = false; }],
  ['missing registration', (f) => { f.state.projects = []; }],
  ['duplicate registration', (f) => { f.state.projects.push(f.project); }],
  ['changed registered path', (f) => { f.state.projects = [{ ...f.project, path: '/elsewhere' }]; }],
  ['missing Space binding', (f) => { delete f.binding.space; }],
  ['pending placement', (f) => { f.placement.state = 'pending'; }],
  ['unavailable placement', (f) => { f.placement.state = 'unavailable'; }],
  ['wrong Space', (f) => { f.binding.space.spaceId = '111111111111'; }],
  ['wrong work address', (f) => { f.binding.directory += '/other'; }],
  ['missing native source', (f) => { f.placement.source = { kind: 'project', directory: f.project.path };
    f.placement.sourceDirectory = f.project.path; }],
  ['missing checkout address', (f) => { delete f.placement.sourceDirectory; }],
  ['missing main capture', (f) => { delete f.placement.main; }],
  ['missing Space', (f) => { f.state.spaces = []; }],
  ['wrong Space address', (f) => { f.state.spaces[0].directory += '/other'; }],
  ['stopped Space', (f) => { f.state.spaces[0].state = 'stopped'; }],
  ['missing provider grant', (f) => { f.state.spaces[0].grants = []; }],
  ['unverified Space', (f) => { f.state.violations = ['damaged']; }],
  ['unavailable host', (f) => { f.state.available = false; }],
  ['stale native root', (f) => { f.state.session.id = 'ses_other'; }],
  ['moved native root', (f) => { f.state.session.location.directory += '/other'; }],
  ['parented native root', (f) => { f.state.session.parentID = 'ses_parent'; }],
  ['archived native root', (f) => { f.state.session.time.archived = 1; }],
])('refuses %s from independently read authority', async (_name, change) => {
  const f = await fixture();
  expect(await f.work.captureCurrent(f.sessionId)).toEqual(f.expected);
  change(f);
  await f.write('work-sessions', { sessionId: f.binding.sessionId }, f.binding);
  await f.write('work-space-placement', { rootSessionId: f.placement.rootSessionId }, f.placement);

  await expect(f.work.captureCurrent(f.sessionId)).rejects.toBeInstanceOf(Error);
  await expect(f.work.captureProofCurrent(f.sessionId)).rejects.toBeInstanceOf(Error);
});

async function assertCaptureOwnership(f) {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.state.beforeRead = async () => { entered.resolve(); await release.promise; };
  const workLock = `${f.fileFor('work-sessions', { sessionId: f.sessionId })}.owner.lock`;
  const placementLock = `${f.fileFor('work-space-placement', { rootSessionId: f.sessionId })}.owner.lock`;
  const mainLock = `${f.fileFor('main-sessions', { botId: 'bot' })}.owner.lock`;
  const capture = withSourceControlFileLock(mainLock, () =>
    withSourceControlFileLock(placementLock, () => f.work.captureProofCurrent(f.sessionId)));
  await Promise.race([entered.promise, capture]);
  try {
    await expect(withSourceControlFileLock(workLock, async () => {}, { waitMs: 0 }))
      .rejects.toMatchObject({ code: 'SOURCE_CONTROL_LOCK_BUSY' });
  } finally { release.resolve(); await capture; }
  expect(await capture).toEqual({ capture: f.expected, configuration: null, providerID: 'fixture' });
}

it('serializes current capture with work ownership while main and placement allocation owners remain held', async () => {
  await assertCaptureOwnership(await fixture());
});

it.each([
  { name: 'work ownership', from: 'records.own({ sessionId }, async () => {',
    to: '(async (operation) => operation())(async () => {', probe: assertCaptureOwnership },
  { name: 'fresh proof configuration', from: 'const bot = await assertSplitNativeCheckout',
    to: 'const { bot } = current; await assertSplitNativeCheckout',
    probe: (f) => assertProofCapture(f, { command: 'space-test', args: ['new-suite', '{files}'] }) },
  { name: 'detached proof configuration', from: 'configuration: structuredClone(bot.proof ?? null)',
    to: 'configuration: bot.proof ?? null',
    probe: (f) => assertProofCapture(f, { command: 'space-test', args: ['new-suite', '{files}'] }) },
])('detects removal of $name in a disposable admission copy', async (mutation) => {
  const f = await fixture();
  const admissionDirectory = path.join(f.dataDir, 'admission-mutant');
  const workDirectory = path.join(f.dataDir, 'work-mutant');
  await fs.mkdir(admissionDirectory);
  await fs.mkdir(workDirectory);
  await mutationModule(admissionDirectory, { module: './work-session-admission.ts', ...mutation });
  const { createBotWorkSessions: changed } = await mutationModule(workDirectory, {
    module: './work-sessions.ts', name: 'admission dependency',
    from: "from './work-session-admission.js'",
    to: `from '${path.join(admissionDirectory, 'correction-mutant.mjs')}'`,
  });
  f.work = changed(f.options);

  await expect(mutation.probe(f)).rejects.toMatchObject({ name: 'AssertionError' });
});

it('preserves local correction and proof admission while refusing the separated capture port locally', async () => {
  const f = await fixture();
  const local = createBotWorkSessions({ ...f.options, separated: false, resolveProject: async () => f.project });

  await expect(local.withCorrectionAdmission(f.sessionId, async ({ local, bot, work, placement, proof }) =>
    ({ local, bot, work, placement, proof }))).resolves.toEqual({
    local: true, bot: f.state.bot, work: f.binding, placement: f.placement, proof: f.state.bot.proof,
  });
  await expect(local.captureCurrent(f.sessionId)).rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_UNAVAILABLE' });
  await expect(local.captureProofCurrent(f.sessionId)).rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_UNAVAILABLE' });
});

it('preserves separated artifact reads after archival and Space loss without enabling local correction', async () => {
  const f = await fixture();
  f.state.session.time.archived = 1;
  f.state.spaces = [];

  await expect(f.work.withArtifactReadAdmission(f.sessionId, async ({ placement, assertOriginAuthor }) => {
    await assertOriginAuthor();
    return placement;
  })).resolves.toEqual(f.placement);
  await expect(f.work.withCorrectionAdmission(f.sessionId, async () => {}))
    .rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_UNAVAILABLE' });
  expect(f.state.requests).toEqual([]);
});
