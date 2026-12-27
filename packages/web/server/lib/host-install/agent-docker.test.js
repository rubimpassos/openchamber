import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { setupAgentDocker, setupFrontDoorDocker } from './agent-docker.js';
import { AGENT, FRONT, hostRoot } from './fake-system.test-support.js';

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function dockerHost(account, { installed = false, responding = true } = {}) {
  const root = await hostRoot(cleanups);
  for (const file of ['newuidmap', 'dockerd-rootless-setuptool.sh']) await fs.writeFile(path.join(root, 'usr/bin', file), '', { mode: 0o755 });
  await fs.mkdir(path.join(root, 'etc'));
  for (const file of ['subuid', 'subgid']) await fs.writeFile(path.join(root, 'etc', file), `${account.name}:100000:65536\n`);
  const unit = path.join(root, account.home, '.config/systemd/user/docker.service');
  const writeUnit = async () => {
    await fs.mkdir(path.dirname(unit), { recursive: true });
    await fs.writeFile(unit, '[Service]\n', { flag: 'wx' });
  };
  if (installed) await writeUnit();
  let active = false;
  let socketReady = false;
  const runtimeDir = `/run/user/${account.uid}`;
  const system = { async run(command, args) {
    if (command !== 'runuser') return '';
    if (args[1] !== account.name || !args.includes(`XDG_RUNTIME_DIR=${runtimeDir}`)) throw new Error('Wrong Docker account');
    if (args.includes('/usr/bin/dockerd-rootless-setuptool.sh')) await writeUnit();
    if (args.includes('enable') && args.includes('--now')) {
      await fs.access(unit);
      active = true;
    }
    if (args.includes('version')) {
      if (!args.includes(`unix://${runtimeDir}/docker.sock`) || !active || !responding || !socketReady) {
        socketReady = active;
        throw new Error('Docker socket does not answer');
      }
      return '28.0.0\n';
    }
    return '';
  } };
  return { root, system, isActive: () => active };
}

it('starts a newly installed front-door daemon and waits for its own socket to answer', async () => {
  const { isActive, ...host } = await dockerHost(FRONT);

  const result = await setupFrontDoorDocker({ ...host, front: FRONT });

  expect(isActive()).toBe(true);
  expect(result).toEqual({ status: 'ready' });
});

it('starts an installed but stopped agent daemon without reinstalling it', async () => {
  const { isActive, ...host } = await dockerHost(AGENT, { installed: true });

  const result = await setupAgentDocker({ ...host, agent: AGENT });

  expect(result).toEqual({ status: 'ready' });
  expect(isActive()).toBe(true);
});

it('reports unavailable when the agent unit starts but its socket never answers', async () => {
  const host = await dockerHost(AGENT, { responding: false });
  const timeout = vi.spyOn(performance, 'now');
  let now = 0;
  timeout.mockImplementation(() => { const current = now; now += 10_000; return current; });
  try {
    const result = await setupAgentDocker({ ...host, agent: AGENT });

    expect(result).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('Docker socket does not answer') });
  } finally { timeout.mockRestore(); }
});
