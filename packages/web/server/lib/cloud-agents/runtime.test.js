import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { runGitCommand } from '../git/service.js';
import { createCheckouts } from './checkout.js';
import { createClaudeCommand } from './claude-command.js';
import { readEnvironments } from './environments.js';
import { createRoutineClient } from './routine-client.js';
import { createCloudAgents } from './runtime.js';
import { createCloudAgentsStore } from './store.js';

const FAKE = fileURLToPath(new URL('./fake-claude.test-support.js', import.meta.url));
const TASK = { title: 'Unit tests', prompt: 'Run the unit tests' };
const RUNNING = '[2026-12-23T21:04:49.210825Z] init: model=claude-haiku-5-5 cwd=/home/user/app\n[2026-12-23T21:04:51.040404Z] assistant: [thinking]';
const finishedWith = (report) => `${RUNNING}\n[2026-12-23T21:05:04.771093Z] assistant: REPORT: ${report}\n[2026-12-23T21:05:05.257180Z] result: success is_error=false turns=2 duration=6s — REPORT: cut short`;

const cleanups = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const setUp = async ({ enabled = true, blocked = false, state = {} } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-cloud-agents-'));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  const github = path.join(root, 'github.git');
  const project = path.join(root, 'app');
  const configDir = path.join(root, 'claude');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });

  const answers = {
    auth: { loggedIn: true, authMethod: 'claude.ai', email: 'someone@example.com', subscriptionType: 'max' },
    environments: [{ id: 'env_1', name: 'Default' }, { id: 'env_2', name: 'Android builds' }],
    create: { body: { trigger: { id: 'trig_1' } } },
    update: { body: {} },
    run: { body: { session_id: 'cse_abc' } },
    get_run_log: { log: RUNNING },
    ...state,
  };
  const answer = (change) => fs.writeFileSync(path.join(root, 'state.json'), JSON.stringify(Object.assign(answers, change)));
  answer({});

  git(root, 'init', '-q', '--bare', '-b', 'main', github);
  git(root, 'clone', '-q', github, project);
  git(project, 'config', 'user.email', 'test@example.com');
  git(project, 'config', 'user.name', 'Test');
  git(project, 'config', 'commit.gpgsign', 'false');
  git(project, 'switch', '-q', '-c', 'main');
  const commit = (file) => {
    fs.writeFileSync(path.join(project, file), file);
    git(project, 'add', file);
    git(project, 'commit', '-qm', file);
    return git(project, 'rev-parse', 'HEAD');
  };
  const pushed = commit('first.txt');
  git(project, 'push', '-q', 'origin', 'main');

  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, FAKE_CLAUDE_DIR: root, CLAUDE_CONFIG_DIR: configDir };
  const claude = createClaudeCommand({ readEnv: () => env });
  const policy = { blocked };
  const cloud = createCloudAgents({
    store: createCloudAgentsStore({ dataDir: path.join(root, 'data') }),
    claude,
    routines: createRoutineClient({ claude, cwd: root }),
    // Everything but the address GitHub would have is the real git.
    checkouts: createCheckouts({
      git: async (directory, args, options) => (args[0] === 'remote'
        ? { success: true, stdout: 'https://github.com/example/app.git', stderr: '' }
        : runGitCommand(directory, args, options)),
    }),
    listEnvironments: () => readEnvironments({ claude, cwd: root, env }),
    listProjectDirectories: async () => [project, path.join(project, '.')],
    readMainBranch: async () => ({ name: 'main', protected: false }),
    isBlocked: () => policy.blocked,
    machineName: () => 'test-pc',
    warn: () => {},
  });
  cleanups.push(() => cloud.close());
  if (enabled) await cloud.change({ enabled: true });
  return {
    cloud, root, project, github, pushed, commit, answer, policy,
    transcripts: () => fs.readdirSync(path.join(configDir, 'projects', 'home')),
    calls: () => {
      const file = path.join(root, 'calls.jsonl');
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
    },
    branches: () => git(github, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n'),
    pushTo: (branch, file) => {
      const cloudClone = fs.mkdtempSync(path.join(root, 'cloud-'));
      git(root, 'clone', '-q', github, cloudClone);
      git(cloudClone, 'switch', '-q', branch);
      fs.writeFileSync(path.join(cloudClone, file), file);
      git(cloudClone, 'add', file);
      git(cloudClone, '-c', 'user.email=c@example.com', '-c', 'user.name=Cloud', '-c', 'commit.gpgsign=false', 'commit', '-qm', file);
      git(cloudClone, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
    },
  };
};

describe('turning the cloud on', () => {
  it('stays off until the user turns it on, then reads the environments although claude never exits', async () => {
    const { cloud, project, calls, transcripts } = await setUp({ enabled: false });
    expect(cloud.describe()).toBeNull();
    await expect(cloud.launch(project, TASK)).rejects.toMatchObject({ code: 'off' });
    expect(calls()).toEqual([]);

    expect(await cloud.change({ enabled: true })).toEqual({ enabled: true, environments: [{ id: 'env_1', name: 'Default' }, { id: 'env_2', name: 'Android builds' }], environmentId: 'env_1', model: null });
    expect(await cloud.settings()).toMatchObject({ enabled: true, signIn: { state: 'ready', account: 'someone@example.com' } });
    expect(cloud.describe()).toMatchObject({ use: 'cloud.run', environments: ['Default', 'Android builds'], defaultEnvironment: 'Default' });
    expect(transcripts()).toEqual([]);
  });

  it('refuses a Claude Code without a claude.ai account and stays off', async () => {
    const { cloud, answer } = await setUp({ enabled: false, state: { auth: { loggedIn: false } } });
    await expect(cloud.change({ enabled: true })).rejects.toMatchObject({ code: 'claude_signed_out' });
    answer({ auth: { loggedIn: true, authMethod: 'console' } });
    await expect(cloud.change({ enabled: true })).rejects.toMatchObject({ code: 'claude_signed_out' });
    expect(cloud.isOn()).toBe(false);
  });

  it('can be turned off while claude gives no answer', async () => {
    const { cloud, project, answer } = await setUp();
    answer({ auth: 'no such thing' });
    expect(await cloud.settings()).toMatchObject({ enabled: true, signIn: { state: 'unreachable' } });
    await expect(cloud.launch(project, TASK)).rejects.toMatchObject({ code: 'claude_unreachable' });
    expect(await cloud.change({ enabled: false })).toMatchObject({ enabled: false });
  });

  it('is closed by the organization policy, also for a run already going', async () => {
    const { cloud, project, policy } = await setUp();
    const { state } = await cloud.launch(project, TASK);
    policy.blocked = true;
    expect(cloud.isOn()).toBe(false);
    for (const attempt of [cloud.settings(), cloud.projects(), cloud.launch(project, TASK), cloud.check(state)]) {
      await expect(attempt).rejects.toMatchObject({ status: 403, code: 'enterprise_mode' });
    }
  });
});

describe('a run', () => {
  it('starts from the commit GitHub has, pushes nothing and brings the report back', async () => {
    const { cloud, project, pushed, answer, calls, branches } = await setUp();
    const launch = await cloud.launch(project, { ...TASK, model: 'haiku', environment: 'android builds' });
    expect(launch).toMatchObject({ title: 'Unit tests', args: { url: 'https://claude.ai/code/session_abc', environment: 'Android builds', model: 'haiku' } });
    expect(branches()).toEqual(['main']);

    const [created, fired] = calls();
    expect(created).toMatchObject({ action: 'create', body: { enabled: false, job_config: { ccr: { environment_id: 'env_2', session_context: { model: 'haiku', sources: [{ git_repository: { url: 'https://github.com/example/app', revision: pushed } }] } } } } });
    expect(created.body.job_config.ccr.events[0].data.message.content).toContain(TASK.prompt);
    expect(fired).toEqual({ action: 'run', trigger_id: 'trig_1' });

    expect(await cloud.check(launch.state)).toEqual({ kind: 'running' });
    answer({ get_run_log: { log: finishedWith('** ¶ 12 passed ¶ 0 failed') } });
    expect(await cloud.check(launch.state)).toEqual({ kind: 'finished', report: '- 12 passed\n- 0 failed' });
  });

  it('rewrites the one routine for the next task, and makes a new one when the user deleted it', async () => {
    const { cloud, project, answer, calls } = await setUp();
    await cloud.launch(project, TASK);
    await cloud.launch(project, TASK);
    expect(calls().map(({ action }) => action)).toEqual(['create', 'run', 'update', 'run']);
    answer({ update: { status: 404 }, create: { body: { trigger: { id: 'trig_2' } } } });
    await cloud.launch(project, TASK);
    expect(calls().slice(4)).toMatchObject([{ action: 'update', trigger_id: 'trig_1' }, { action: 'create' }, { action: 'run', trigger_id: 'trig_2' }]);
  });

  it('never fires a task under the text of another one started at the same time', async () => {
    const { cloud, project, calls } = await setUp();
    await cloud.launch(project, TASK);
    await Promise.all(['first', 'second', 'third'].map((prompt) => cloud.launch(project, { ...TASK, prompt })));
    expect(calls().slice(2).map(({ action }) => action)).toEqual(['update', 'run', 'update', 'run', 'update', 'run']);
  });

  it('sends commits GitHub lacks on a branch of its own and removes it once the run ends', async () => {
    const { cloud, project, commit, calls, branches } = await setUp();
    const local = commit('second.txt');
    const { state } = await cloud.launch(project, TASK);
    expect(branches()).toEqual([state.branch, 'main']);
    expect(calls()[0].body.job_config.ccr.session_context.sources[0].git_repository.revision).toBe(local);
    await cloud.release(state);
    expect(branches()).toEqual(['main']);
  });

  it('removes that branch when the cloud refuses the run', async () => {
    const { cloud, project, commit, branches } = await setUp({ state: { run: { status: 429, body: { error: { message: 'Too many runs' } } } } });
    commit('second.txt');
    await expect(cloud.launch(project, TASK)).rejects.toMatchObject({ status: 429, code: 'limit', message: expect.stringContaining('Too many runs') });
    expect(branches()).toEqual(['main']);
  });

  it('leaves the branch alone when the answer to the start got lost, since the run may be going', async () => {
    const { cloud, project, commit, answer, branches } = await setUp({ state: { run: { dies: true } } });
    commit('second.txt');
    await expect(cloud.launch(project, TASK)).rejects.toMatchObject({ code: 'claude_unreachable', message: expect.stringContaining('may have started') });
    expect(branches()).toHaveLength(2);
    answer({ run: { body: { session_id: 'cse_def' } } });
    const { state } = await cloud.launch(project, TASK);
    await cloud.release(state);
    expect(branches()).toEqual(['main']);
  });

  it('names the branch with the files the task asked for and leaves it for the session', async () => {
    const { cloud, project, commit, answer, branches, pushTo } = await setUp();
    commit('second.txt');
    const { state } = await cloud.launch(project, { ...TASK, returnFiles: true });
    answer({ get_run_log: { log: finishedWith('Built it') } });
    expect((await cloud.check(state)).report).toBe('Built it\n\nIt pushed no files.');

    pushTo(state.branch, 'app.apk');
    expect((await cloud.check(state)).report).toContain(`git fetch origin ${state.branch}`);
    await cloud.release(state);
    expect(branches()).toEqual([state.branch, 'main']);
  });

  it('keeps files the run pushed although nobody has read its report yet', async () => {
    const { cloud, project, commit, branches, pushTo } = await setUp();
    commit('second.txt');
    const { state } = await cloud.launch(project, { ...TASK, returnFiles: true });
    pushTo(state.branch, 'app.apk');
    await cloud.release(state);
    expect(branches()).toEqual([state.branch, 'main']);
  });

  it('reports and cleans up after a run whose worktree is gone, and still reports when the whole repository is', async () => {
    const { cloud, root, project, answer, branches } = await setUp();
    const worktree = path.join(root, 'worktree');
    git(project, 'worktree', 'add', '-q', '-b', 'feature', worktree);
    git(worktree, 'commit', '-q', '--allow-empty', '-m', 'local');
    const { state } = await cloud.launch(worktree, { ...TASK, returnFiles: true });
    git(project, 'worktree', 'remove', worktree);
    answer({ get_run_log: { log: finishedWith('Built it') } });
    expect((await cloud.check(state)).report).toBe('Built it\n\nIt pushed no files.');
    await cloud.release(state);
    expect(branches()).toEqual(['main']);

    fs.rmSync(project, { recursive: true });
    expect((await cloud.check(state)).report).toMatch(/^Built it\n\nWhether it pushed files could not be checked/);
  });

  it('sends only the commit: no tag of the user goes along', async () => {
    const { cloud, project, github, commit } = await setUp();
    git(project, 'config', 'push.followTags', 'true');
    commit('second.txt');
    git(project, 'tag', '-a', 'v1.0.0', '-m', 'not released yet');
    await cloud.launch(project, TASK);
    expect(git(github, 'tag')).toBe('');
  });

  it('gives a second run of the same unpushed commit a branch of its own', async () => {
    const { cloud, project, commit, branches } = await setUp();
    commit('second.txt');
    const first = await cloud.launch(project, TASK);
    const second = await cloud.launch(project, TASK);
    await cloud.release(first.state);
    expect(branches()).toEqual([second.state.branch, 'main']);
  });

  it('tries a branch it could not delete again when the next run ends', async () => {
    const { cloud, project, github, pushed, commit, branches } = await setUp();
    const { state: next } = await cloud.launch(project, TASK);
    expect(next).toMatchObject({ commit: pushed, pushed: false });
    commit('second.txt');
    const { state } = await cloud.launch(project, TASK);
    fs.renameSync(github, `${github}.offline`);
    await cloud.release(state);
    fs.renameSync(`${github}.offline`, github);
    expect(branches()).toEqual([state.branch, 'main']);
    await cloud.release(next);
    expect(branches()).toEqual(['main']);
  });

  it('reports a run that failed or whose session is gone as not done', async () => {
    const { cloud, project, answer } = await setUp();
    const { state } = await cloud.launch(project, TASK);
    answer({ get_run_log: { log: '[2026-12-23T21:23:54.387302Z] result: error_during_execution is_error=true turns=0 duration=0s errors=["The requested branch or commit was not found."]' } });
    expect(await cloud.check(state)).toEqual({ kind: 'finished', report: 'The run failed: The requested branch or commit was not found.' });
    answer({ get_run_log: { status: 404 } });
    expect(await cloud.check(state)).toEqual({ kind: 'finished', report: expect.stringContaining('deleted') });
  });

  it('keeps going while the cloud session was asked for more after an answer, and says which model stood in', async () => {
    const { cloud, project, answer } = await setUp();
    const { state } = await cloud.launch(project, TASK);
    answer({ get_run_log: { log: `${finishedWith('Early')}\n[2026-12-23T21:05:06.000000Z] user: Stop hook feedback` } });
    expect(await cloud.check(state)).toEqual({ kind: 'running' });
    const fallback = '[2026-12-23T21:23:54.609518Z] system/model_fallback: Switched to Opus 5 because claude-nope-9 is not available';
    answer({ get_run_log: { log: `${fallback}\n${finishedWith('Done')}` } });
    expect((await cloud.check(state)).report).toBe('Done\n\nSwitched to Opus 5 because claude-nope-9 is not available');
  });

  it('refuses before anything leaves this computer: files not committed, another vendor\'s model, an unknown environment', async () => {
    const { cloud, project, calls } = await setUp();
    fs.writeFileSync(path.join(project, 'draft.txt'), 'draft');
    await expect(cloud.launch(project, TASK)).rejects.toThrow('draft.txt');
    await expect(cloud.launch(project, { ...TASK, model: 'gpt-5' })).rejects.toThrow('Claude models only');
    await expect(cloud.launch(project, { ...TASK, environment: 'Windows' })).rejects.toThrow('Default, Android builds');
    expect(calls()).toEqual([]);
    await cloud.launch(project, { ...TASK, allowUncommitted: true });
  });
});

describe('the projects', () => {
  it('lists a repository once with its access and main branch, and uses the environment chosen for it', async () => {
    const { cloud, project, calls } = await setUp();
    expect(await cloud.projects()).toEqual([{ directory: project, repository: 'example/app', environmentId: null, reachable: true, mainBranch: { name: 'main', protected: false } }]);
    expect(calls().some(({ action }) => action === 'run')).toBe(false);
    await cloud.change({ project: { directory: project, environmentId: 'env_2' } });
    expect((await cloud.launch(project, TASK)).args.environment).toBe('Android builds');
  });

  it('tells a repository Claude cannot open apart from a check that failed', async () => {
    const { cloud, project, answer } = await setUp({ state: { create: { status: 403, body: { error: { message: 'no access', sub_reason: 'repo_access_denied' } } } } });
    expect((await cloud.projects())[0].reachable).toBe(false);
    await expect(cloud.launch(project, TASK)).rejects.toMatchObject({ code: 'repository_access', message: expect.stringContaining('/web-setup') });
    answer({ create: { status: 500, body: { error: { message: 'down' } } } });
    expect((await cloud.projects())[0].reachable).toBeNull();
  });
});
