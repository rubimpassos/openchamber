import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { removeTestHosts } from '../spaces/code-in-bait.js';
import { cleanupNativeCorrections, mutationModule, nativeCorrectionFixture, SPACE_ID } from './native-work-correction.test-support.js';

afterEach(async () => { await cleanupNativeCorrections(); removeTestHosts(); });

const captureFor = (f) => ({ spaceId: SPACE_ID, sourceDirectory: f.checkout.directory,
  spacePath: f.state.placement.capture.directory, source: f.state.placement.source });

async function assertExclusiveExport(f) {
  const primary = f.primaryState();
  const entered = Promise.withResolvers();
  const released = Promise.withResolvers();
  const policyEntered = Promise.withResolvers();
  const policyReleased = Promise.withResolvers();
  const readPolicy = f.gatekeeper.readPolicy;
  let firstPolicy = true;
  f.gatekeeper.readPolicy = async (id) => {
    const result = await readPolicy(id);
    if (firstPolicy) { firstPolicy = false; policyEntered.resolve(); await policyReleased.promise; }
    return result;
  };
  const earlierAccess = f.journey.listSpaces({ access: true });
  await policyEntered.promise;
  f.state.beforeExport = async () => { entered.resolve(); await released.promise; };
  fs.writeFileSync(path.join(f.inside, 'value.js'), 'export const value = 2;\n');

  const correction = f.build()(f.sessionId);
  await entered.promise;
  try {
    policyReleased.resolve();
    expect((await earlierAccess)[0]).toMatchObject({ access: 'granted' });
    expect((await f.journey.listSpaces({ access: true }))[0]).toMatchObject({ state: 'running', access: 'granted' });
    await expect(f.journey.stopSpace(SPACE_ID)).rejects.toMatchObject({ code: 'space_busy' });
    await expect(f.journey.startSpace(SPACE_ID)).rejects.toMatchObject({ code: 'space_busy' });
    await expect(f.journey.restartSpace(SPACE_ID)).rejects.toMatchObject({ code: 'space_busy' });
    await expect(f.journey.restartOpenCode(SPACE_ID)).rejects.toMatchObject({ code: 'space_busy' });
    await expect(f.journey.removeSpace(SPACE_ID)).rejects.toMatchObject({ code: 'space_busy' });
    await expect(f.journey.previewApply(SPACE_ID)).rejects.toMatchObject({ code: 'space_busy' });
    await expect(f.journey.exportNativeResult(captureFor(f))).rejects.toMatchObject({ code: 'space_busy' });
    await expect(f.journey.applySpace(SPACE_ID, { as: 'branch', branch: 'fixture-result', removeAfterwards: false }))
      .rejects.toMatchObject({ code: 'space_busy' });
    expect((await f.place.list())[0]).toMatchObject({ id: SPACE_ID, state: 'running' });
  } finally {
    policyReleased.resolve();
    released.resolve();
    await correction;
  }

  expect(f.state.exports).toBe(1);
  expect(f.state.applyDescriptions).toBe(0);
  expect(f.primaryState()).toEqual(primary);
  expect(await f.journey.stopSpace(SPACE_ID)).toMatchObject({ state: 'exited' });
}

it('keeps a normal native export exclusive against lifecycle changes while fresh access reads remain available', async () => {
  await assertExclusiveExport(await nativeCorrectionFixture());
});

async function assertCaptureRefused(f, change) {
  const capture = captureFor(f);
  switch (change) {
    case 'repository': capture.sourceDirectory = path.join(f.host.root, 'other-owned-checkout'); break;
    case 'path': capture.spacePath += '-other'; break;
    case 'source': capture.source = { ...capture.source, sessionId: 'ses_another_work' }; break;
    case 'stored-repository': f.spaceRecords.update(SPACE_ID, { repository: f.directory }); break;
    case 'stored-path': f.spaceRecords.update(SPACE_ID, { spacePath: `${capture.spacePath}-relocated` }); break;
    case 'missing-record': f.spaceRecords.remove(SPACE_ID); break;
    case 'unregistered': f.state.projects = []; break;
    default: throw new Error(`Unknown capture case ${change}`);
  }

  await expect(f.journey.exportNativeResult(capture)).rejects.toMatchObject({ code: 'agent_source_mismatch' });

  expect(f.state.exports).toBe(0);
}

it.each(['repository', 'path', 'source', 'stored-repository', 'stored-path', 'missing-record', 'unregistered'])
  ('checks the current %s capture before native Code Out', async (change) => {
    await assertCaptureRefused(await nativeCorrectionFixture(), change);
  });

it('retains an export intent after a known journey busy refusal and exports no replacement on replay', async () => {
  const f = await nativeCorrectionFixture();
  const entered = Promise.withResolvers();
  const released = Promise.withResolvers();
  f.state.beforeExport = async () => { entered.resolve(); await released.promise; };
  const first = f.journey.exportNativeResult(captureFor(f));
  await entered.promise;
  try {
    await expect(f.build()(f.sessionId)).rejects.toMatchObject({ code: 'space_busy' });
  } finally {
    released.resolve();
    await first;
  }

  await expect(f.build()(f.sessionId)).rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_EXPORT_UNSETTLED' });
  expect(f.state.exports).toBe(1);
});

async function assertReceiptRefused(f) {
  fs.writeFileSync(path.join(f.inside, 'value.js'), 'export const value = 2;\n');
  f.state.afterExport = async (value) => ({ ...value, association: { ...value.association, spaceId: 'ff'.repeat(6) } });
  await expect(f.build()(f.sessionId)).rejects.toMatchObject({ code: 'agent_source_mismatch' });
}

it.each([
  { name: 'exclusive slot', from: 'if (busy.has(spaceId))', to: 'if (false)' },
  { name: 'preview generation', module: '../spaces/journey-code-out.ts',
    from: "      return { ...brought, association };\n    }, 'preview');",
    to: "      return { ...brought, association };\n    }, 'mutation');" },
  { name: 'captured repository', module: '../spaces/journey-code-out.ts',
    from: 'repository !== capture.sourceDirectory ||', to: 'false ||' },
  { name: 'receipt association', module: '../spaces/journey-code-out.ts',
    from: 'if (association.spaceId !== capture.spaceId || !sameTransferSource(association.source, capture.source)) {',
    to: 'if (false) {' },
])('the ordinary $name assertion fails in a disposable journey and passes with its protection', async (mutation) => {
  const original = await nativeCorrectionFixture();
  const changedOwner = await mutationModule(original.host.root, { ...mutation, module: mutation.module ?? '../spaces/journey.ts' });
  let mutant = changedOwner.createSpaceJourney;
  if (mutation.module) {
    const directory = path.join(original.host.root, 'journey-mutant');
    fs.mkdirSync(directory);
    const dependency = pathToFileURL(path.join(original.host.root, 'correction-mutant.mjs')).href;
    ({ createSpaceJourney: mutant } = await mutationModule(directory, {
      name: mutation.name, module: '../spaces/journey.ts',
      from: "from './journey-code-out.js';", to: `from '${dependency}';`,
    }));
  }
  const changed = await nativeCorrectionFixture('pr', mutant);
  const probe = (f) => {
    switch (mutation.name) {
      case 'exclusive slot':
      case 'preview generation': return assertExclusiveExport(f);
      case 'captured repository': return assertCaptureRefused(f, 'repository');
      case 'receipt association': return assertReceiptRefused(f);
      default: throw new Error(`Unknown journey mutation ${mutation.name}`);
    }
  };

  await expect(probe(changed)).rejects.toMatchObject({ name: 'AssertionError' });
  await probe(original);
});
