import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import yaml from 'yaml';

const readWorkflow = (name) => yaml.parse(fs.readFileSync(fileURLToPath(new URL(`../.github/workflows/${name}`, import.meta.url)), 'utf8'));
const workflow = readWorkflow('release.yml');
const canary = readWorkflow('canary.yml');
const sharedWeb = readWorkflow('build-shared-web.yml');

test('manifests combine after partial build failures while publication stays strict', () => {
  assert.equal(
    workflow.jobs['combine-electron-manifests'].if,
    "${{ !cancelled() && needs.create-release.result == 'success' }}",
  );
  // Skipped jobs count as done; any failure still stops the release.
  assert.equal(workflow.jobs['finalize-release'].if, '${{ !cancelled() && !failure() }}');
});

const needsOf = (job) => [job.needs ?? []].flat();
const stepIndex = (job, matches) => job.steps.findIndex(matches);

test('Windows and Linux builds start beside the shared web build and wait for it before using it', () => {
  // await-shared-web looks the producer up by the name GitHub gives it: caller job / called job.
  const { inputs } = yaml.parse(fs.readFileSync(fileURLToPath(new URL('../.github/actions/await-shared-web/action.yml', import.meta.url)), 'utf8'));
  assert.equal(inputs.job_name.default, `shared-web / ${Object.keys(sharedWeb.jobs)[0]}`);

  const builds = [
    [workflow, 'build-desktop-electron-windows'], [workflow, 'build-desktop-electron-linux'],
    [canary, 'build-windows'], [canary, 'build-linux'],
  ];
  for (const [{ jobs }, name] of builds) {
    const job = jobs[name];
    assert.ok(jobs['shared-web'], name);
    assert.ok(!needsOf(job).includes('shared-web'), name);
    assert.deepEqual(needsOf(jobs['shared-web']), needsOf(job), name);
    assert.equal(job.permissions.actions, 'read', name);
    const restored = stepIndex(job, (step) => step.uses === './.github/actions/await-shared-web');
    const staged = stepIndex(job, (step) => step.run?.includes('build:web-assets'));
    assert.ok(restored >= 0 && restored < staged, name);
  }
});

test('nothing is published before every platform is built', () => {
  const upstream = (jobs, name, seen = new Set()) => {
    for (const need of needsOf(jobs[name])) if (!seen.has(need)) upstream(jobs, need, seen.add(need));
    return seen;
  };
  const release = upstream(workflow.jobs, 'finalize-release');
  for (const name of ['build-desktop-electron-windows', 'build-desktop-electron-linux', 'package-tarball', 'mobile-release', 'shared-web']) assert.ok(release.has(name), name);
  const night = upstream(canary.jobs, 'publish');
  for (const name of ['build-windows', 'build-linux', 'build-android', 'package-tarball']) assert.ok(night.has(name), name);
});
