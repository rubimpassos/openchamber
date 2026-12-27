import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { HostSystem } from './host-support.js';
import { readOptionalText } from './host-files.js';
import { hasCode } from './host-inputs.js';

const RANGE = 65536;
const FIRST_RANGE = 100000;
const READY_TIMEOUT_MS = 10_000;
const PROBE_TIMEOUT_MS = 2_000;
const PROBE_INTERVAL_MS = 250;
const SYSTEM_PATH = '/usr/local/bin:/usr/bin:/bin';

type DockerAccount = { readonly name: string; readonly home: string; readonly uid: number };
type DockerSetup = {
  readonly root?: string;
  readonly system: Pick<HostSystem, 'run'>;
  readonly say?: (message: string) => void;
};
type DockerSetupResult = { readonly status: 'ready' } | { readonly status: 'unavailable'; readonly reason: string };
const hasRange = (text: string | null, name: string) => text?.split('\n').some((line) => line.startsWith(`${name}:`) && Number(line.split(':')[2]) > 0);

async function ensureSubordinateIds({ root, system, account }: {
  readonly root: string; readonly system: DockerSetup['system']; readonly account: Pick<DockerAccount, 'name'>;
}) {
  const ranges = await readOptionalText(path.join(root, '/etc/subuid')) ?? '';
  const gids = await readOptionalText(path.join(root, '/etc/subgid')) ?? '';
  if (hasRange(ranges, account.name) && hasRange(gids, account.name)) return false;
  let end = FIRST_RANGE;
  for (const line of `${ranges}\n${gids}`.split('\n')) {
    const [, start = NaN, count = NaN] = line.split(':').map(Number);
    if (Number.isSafeInteger(start) && Number.isSafeInteger(count) && start + count > end) end = start + count;
  }
  const start = Math.ceil(end / RANGE) * RANGE;
  const span = `${start}-${start + RANGE - 1}`;
  await system.run('usermod', ['--add-subuids', span, '--add-subgids', span, account.name]);
  return true;
}

async function setupRootlessDocker({ root = '/', system, account, say = () => {} }: DockerSetup & { readonly account: DockerAccount }): Promise<DockerSetupResult> {
  const unavailable = (reason: string): DockerSetupResult => { say(`docker for ${account.name}: unavailable (${reason})`); return { status: 'unavailable', reason }; };
  try {
    const ranges = await readOptionalText(path.join(root, '/etc/subuid'));
    const gids = await readOptionalText(path.join(root, '/etc/subgid'));
    if (![ranges, gids].every((text) => hasRange(text, account.name))) return unavailable(`${account.name} has no subordinate IDs`);
    const unit = await fs.lstat(path.join(root, account.home, '.config/systemd/user/docker.service')).catch((error) => {
      if (hasCode(error, 'ENOENT')) return null;
      throw error;
    });
    let tool;
    if (!unit) {
      for (const directory of ['/usr/bin', '/usr/local/bin']) {
        const candidate = path.join(directory, 'dockerd-rootless-setuptool.sh');
        if (await fs.access(path.join(root, candidate), fs.constants.X_OK).then(() => true, () => false)) { tool = candidate; break; }
      }
      if (!tool || !await fs.access(path.join(root, '/usr/bin/newuidmap'), fs.constants.X_OK).then(() => true, () => false)) return unavailable('rootless Docker tools are missing');
    }
    await system.run('loginctl', ['enable-linger', account.name]);
    await system.run('systemctl', ['start', `user@${account.uid}.service`]);
    const runtimeDir = `/run/user/${account.uid}`;
    const socket = `unix://${runtimeDir}/docker.sock`;
    const asAccount = (args: readonly string[], timeout?: number) => system.run('runuser', [
      '-u', account.name, '--', 'env', `HOME=${account.home}`, `XDG_RUNTIME_DIR=${runtimeDir}`, `PATH=${SYSTEM_PATH}`, ...args,
    ], { env: { PATH: `${SYSTEM_PATH}:/usr/sbin:/sbin` }, ...(timeout === undefined ? {} : { timeout }) });
    if (tool) await asAccount([tool, 'install']);
    await asAccount(['systemctl', '--user', 'enable', '--now', 'docker.service']);
    const deadline = performance.now() + READY_TIMEOUT_MS;
    let remaining = READY_TIMEOUT_MS;
    let reason = 'daemon did not answer';
    while (remaining > 0) {
      try {
        await asAccount(['docker', '--host', socket, 'version', '--format', '{{.Server.Version}}'], Math.min(PROBE_TIMEOUT_MS, remaining));
        say(`docker for ${account.name}: ready`);
        return { status: 'ready' };
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        reason = error.message;
      }
      remaining = Math.ceil(deadline - performance.now());
      if (remaining > 0) await delay(Math.min(PROBE_INTERVAL_MS, remaining));
      remaining = Math.ceil(deadline - performance.now());
    }
    return unavailable(`${socket} did not become ready: ${reason}`);
  } catch (error) { return unavailable(error instanceof Error ? error.message : String(error)); }
}

export const setupAgentDocker = ({ agent, ...rest }: DockerSetup & { readonly agent: DockerAccount }) => setupRootlessDocker({ account: agent, ...rest });

export async function setupFrontDoorDocker({ root = '/', system, front, say = () => {} }: DockerSetup & { readonly front: DockerAccount }): Promise<DockerSetupResult> {
  try {
    await ensureSubordinateIds({ root, system, account: front });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    say(`docker for ${front.name}: unavailable (${reason})`);
    return { status: 'unavailable', reason };
  }
  return setupRootlessDocker({ root, system, account: front, say });
}
