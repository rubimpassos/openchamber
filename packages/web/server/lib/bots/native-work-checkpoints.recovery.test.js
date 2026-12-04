import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { removeTestHosts } from '../spaces/code-in-bait.js';
import { botGit } from './production-git.js';
import { cleanupNativeCorrections } from './native-work-correction.test-support.js';
import { checkpointFixture, fixed, regression } from './native-work-checkpoints.test-support.js';

afterEach(async () => { vi.restoreAllMocks(); await cleanupNativeCorrections(); removeTestHosts(); });

async function prepare(phase) {
  const f = await checkpointFixture();
  f.write('value.test.js', regression);
  if (phase === 'fix') {
    await f.build().checkpoint(f.sessionId, 'regression');
    f.write('value.js', fixed);
  }
  return f;
}

it('serializes repeated regression requests across reconstructed owners into one immutable result', async () => {
  const f = await prepare('regression');

  const results = await Promise.all([f.build().checkpoint(f.sessionId, 'regression'),
    f.build().checkpoint(f.sessionId, 'regression')]);

  expect(results[1]).toEqual(results[0]);
  expect(f.checkpointState.requests).toHaveLength(1);
});

it.each(['regression', 'fix'])('records %s intent before export and refuses a lost reply across restart', async (phase) => {
  const f = await prepare(phase);
  const before = f.checkpointState.requests.length;
  f.checkpointState.before = async () => {
    expect(f.readRecord().state).toBe(`${phase}-exporting`);
  };
  const lost = new Error('Calculator snapshot reply lost');
  f.checkpointState.after = async () => { throw lost; };

  await expect(f.build().checkpoint(f.sessionId, phase)).rejects.toBe(lost);
  f.write('value.js', 'export const value = 100;\n');
  await expect(f.build().checkpoint(f.sessionId, phase))
    .rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_EXPORT_UNSETTLED', state: 'needs-you' });

  expect(f.checkpointState.requests).toHaveLength(before + 1);
  expect(await botGit(f.checkout.directory, ['rev-parse', 'HEAD'])).toBe(`${f.baseSha}\n`);
});

it.each(['regression', 'fix'])('starts no %s export when saving its intent fails', async (phase) => {
  const f = await prepare(phase);
  const before = f.checkpointState.requests.length;
  const rename = fsPromises.rename.bind(fsPromises);
  const failure = Object.assign(new Error('Intent storage unavailable'), { code: 'EIO' });
  const spy = vi.spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
    if (String(to).includes('/native-work-correction/') && JSON.parse(fs.readFileSync(from, 'utf8')).state === `${phase}-exporting`) throw failure;
    return rename(from, to);
  });

  await expect(f.build().checkpoint(f.sessionId, phase)).rejects.toBe(failure);
  spy.mockRestore();

  expect(f.checkpointState.requests).toHaveLength(before);
  expect((await f.build().checkpoint(f.sessionId, phase)).phase).toBe(phase);
});

it.each([
  ['regression', false], ['fix', false], ['regression', true], ['fix', true],
])('handles the %s receipt write with post-rename failure=%s without another export', async (phase, committed) => {
  const f = await prepare(phase);
  const before = f.checkpointState.requests.length;
  const rename = fsPromises.rename.bind(fsPromises);
  const failure = Object.assign(new Error('Receipt write interrupted'), { code: 'EIO' });
  const finalState = phase === 'regression' ? 'regression' : 'candidate';
  const spy = vi.spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
    if (String(to).includes('/native-work-correction/') && JSON.parse(fs.readFileSync(from, 'utf8')).state === finalState) {
      if (committed) await rename(from, to);
      throw failure;
    }
    return rename(from, to);
  });

  await expect(f.build().checkpoint(f.sessionId, phase)).rejects.toBe(failure);
  spy.mockRestore();
  const stored = f.readRecord();
  if (committed) {
    const replay = await f.build().checkpoint(f.sessionId, phase);
    expect(replay.resultSha).toBe(phase === 'regression' ? stored.regressionSha : stored.resultSha);
  } else {
    await expect(f.build().checkpoint(f.sessionId, phase))
      .rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_EXPORT_UNSETTLED' });
  }

  expect(f.checkpointState.requests).toHaveLength(before + 1);
});

it('replays the sealed fix through interrupted adoption without resolving or exporting a replacement', async () => {
  const f = await prepare('fix');
  const fix = await f.build().checkpoint(f.sessionId, 'fix');
  const file = `${f.checkout.directory}.json`;
  const rename = fsPromises.rename.bind(fsPromises);
  const failure = Object.assign(new Error('Adoption finalization interrupted'), { code: 'EIO' });
  const spy = vi.spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
    if (to === file && JSON.parse(fs.readFileSync(from, 'utf8')).state === 'ready') throw failure;
    return rename(from, to);
  });
  await expect(f.build()(f.sessionId)).rejects.toBe(failure);
  spy.mockRestore();
  await expect(f.checkouts.resolve(f.request)).rejects.toMatchObject({ code: 'BOT_WORKTREE_CREATE_UNSETTLED' });
  f.write('value.js', 'export const value = 100;\n');

  const adopted = await f.build()(f.sessionId);

  expect(adopted.resultSha).toBe(fix.resultSha);
  expect(fs.readFileSync(path.join(f.checkout.directory, 'value.js'), 'utf8')).toBe(fixed);
  expect(f.checkpointState.requests).toHaveLength(2);
  expect(f.state.exports).toBe(0);
});

it.each(['candidate', 'exporting'])('retains a v1 %s record and its original correction recovery', async (state) => {
  const f = await checkpointFixture();
  f.write('value.js', fixed);
  if (state === 'exporting') f.state.afterExport = async () => { throw new Error('Ordinary v1 reply lost'); };
  let original;
  try { original = await f.build()(f.sessionId); }
  catch (error) { if (state !== 'exporting' || !(error instanceof Error) || error.message !== 'Ordinary v1 reply lost') throw error; }
  const saved = fs.readFileSync(f.correctionFile());

  await expect(f.build().checkpoint(f.sessionId, 'regression')).rejects.toMatchObject({ code: 'BOT_NATIVE_CHECKPOINT_CONFLICT' });

  expect(fs.readFileSync(f.correctionFile())).toEqual(saved);
  expect(f.checkpointState.requests).toHaveLength(0);
  if (original) expect(await f.build()(f.sessionId)).toEqual(original);
  else await expect(f.build()(f.sessionId)).rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_EXPORT_UNSETTLED' });
  expect(f.state.exports).toBe(1);
});

it('refuses malformed checkpoint persistence without replacing it or exporting new work', async () => {
  const f = await prepare('regression');
  await f.build().checkpoint(f.sessionId, 'regression');
  const file = f.correctionFile();
  fs.writeFileSync(file, '{"version":2,"state":"candidate"}');

  await expect(f.build().checkpoint(f.sessionId, 'fix')).rejects.toThrow();
  await expect(f.build()(f.sessionId)).rejects.toThrow();

  expect(fs.readFileSync(file, 'utf8')).toBe('{"version":2,"state":"candidate"}');
  expect(f.checkpointState.requests).toHaveLength(1);
});
