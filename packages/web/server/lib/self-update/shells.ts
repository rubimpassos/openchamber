import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import type { OpenCodeClient } from '@opencode/client';
import type { OpenCodeLifecycleState } from '../opencode/lifecycle.js';
import type { SessionActivityOptions } from '../opencode/session-activity.js';
import { isString } from '../shared/object-guards.js';

export type UpdateShellSource = Pick<SessionActivityOptions, 'buildOpenCodeUrl' | 'getOpenCodeAuthHeaders'> & {
  state: Pick<OpenCodeLifecycleState, 'openCodeProcess' | 'isOpenCodeReady' | 'isRestartingOpenCode' | 'isExternalOpenCode'>;
  skipStart: boolean;
};

export type UpdateShellState = 'idle' | 'busy' | 'unknown';

export interface UpdateShellCommand {
  command: string;
  sessionId?: string | undefined;
  sessionTitle?: string | undefined;
}

export interface UpdateShells {
  state: UpdateShellState;
  commands: UpdateShellCommand[];
}

type RunningShell = Pick<UpdateShellCommand, 'command' | 'sessionId'> & { pid: number | undefined };

const COMMAND_TEXT_LIMIT = 500;
const SHELL_CHECK_LIMIT_MS = 3000;
const SESSION_TITLES_LIMIT_MS = 500;

export function shellUpdateError(state: UpdateShellState) {
  if (state === 'idle') return null;
  return state === 'busy'
    ? { code: 'UPDATE_SHELL_BUSY', error: 'A shell command is running. Let it finish or stop it, then retry the update.' }
    : { code: 'UPDATE_SHELL_UNKNOWN', error: 'Could not check for running shell commands. Check the OpenCode connection and retry the update.' };
}

async function linuxChildren(pid: number) {
  const tasks = `/proc/${pid}/task`;
  const threads = await readdir(tasks);
  const lists = await Promise.all(threads.map(thread => readFile(`${tasks}/${thread}/children`, 'utf8')));
  return lists.flatMap(list => list.trim().split(/\s+/).filter(Boolean).map(Number));
}

async function linuxProcess(pid: number) {
  if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('Invalid process ID');
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
  const [status, parent, , , tty] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  if (!status || !tty || !parent) throw new Error('Incomplete process state');
  return { parent: Number(parent), terminal: tty !== '0', exited: status === 'Z' || status === 'X' };
}

const linuxStrings = async (pid: number, file: 'cmdline' | 'environ') =>
  (await readFile(`/proc/${pid}/${file}`, 'utf8').catch(() => '')).split('\0').filter(Boolean);

async function belongsToLaunch(server: number, launcher: number) {
  const visited = new Set<number>();
  let pid = server;
  while (pid !== launcher) {
    if (pid <= 1 || visited.has(pid)) return false;
    visited.add(pid);
    pid = (await linuxProcess(pid)).parent;
  }
  return true;
}

function commandText(argv: string[]) {
  const flag = argv.indexOf('-c');
  const operand = argv.findIndex((value, index) => index > 0 && !/^[-+]/.test(value) && !/^[-+]o$/i.test(argv[index - 1] ?? ''));
  const runsText = /^(?:ba|da|fi|k|z)?sh$/.test(path.basename(argv[0] ?? '')) && flag > 0 && flag < operand;
  return runsText ? argv[flag + 1] ?? '' : argv.join(' ');
}

async function addDaemonCommands(pid: number, running: RunningShell[]) {
  const listed = new Set(running.map(shell => shell.pid));
  for (const child of await linuxChildren(pid)) {
    if ((await readFile(`/proc/${child}/comm`, 'utf8')).trim() !== 'opencode-pty') continue;
    for (const command of await linuxChildren(child)) {
      const { parent, terminal, exited } = await linuxProcess(command);
      if (parent !== child) throw new Error('The shell process changed during the check');
      if (terminal || exited || listed.has(command)) continue;
      const sessionId = (await linuxStrings(command, 'environ')).find(entry => entry.startsWith('OPENCODE_SESSION_ID='))?.split('=')[1];
      running.push({ pid: command, command: commandText(await linuxStrings(command, 'cmdline')), sessionId });
    }
  }
}

async function withSessionTitles(client: OpenCodeClient, shells: RunningShell[]): Promise<UpdateShellCommand[]> {
  const signal = AbortSignal.timeout(SESSION_TITLES_LIMIT_MS);
  const sessions = new Set(shells.flatMap(({ sessionId }) => sessionId ? [sessionId] : []));
  const titles = new Map(await Promise.all([...sessions].map(async sessionID => {
    const session = await client.session.get({ sessionID }, { signal }).catch(() => null);
    return [sessionID, session?.title] as const;
  })));
  return shells.map(({ pid, command, sessionId }) => ({
    command: command.trim().slice(0, COMMAND_TEXT_LIMIT) || `PID ${pid}`,
    sessionId,
    sessionTitle: sessionId && titles.get(sessionId),
  }));
}

export async function readUpdateShells({ state, skipStart, buildOpenCodeUrl, getOpenCodeAuthHeaders }: UpdateShellSource): Promise<UpdateShells> {
  const answer = (shells: UpdateShellState): UpdateShells => ({ state: shells, commands: [] });
  if (state.isExternalOpenCode || skipStart) return answer('idle');
  const owner = state.openCodeProcess;
  if (!owner || !state.isOpenCodeReady || state.isRestartingOpenCode) return answer('unknown');
  try {
    const { OpenCode } = await import('@opencode/client');
    const client = OpenCode.make({ baseUrl: String(buildOpenCodeUrl('/', '')).replace(/\/$/, ''), headers: getOpenCodeAuthHeaders() });
    const options = { signal: AbortSignal.timeout(SHELL_CHECK_LIMIT_MS) };
    const running: RunningShell[] = [];
    const readAll = async () => {
      const locations = await client.debug.location.list(options);
      if (!Array.isArray(locations)) return false;
      let complete = true;
      for (const { directory } of locations) {
        if (!isString(directory) || !directory) return false;
        const { data } = await client.shell.list({ location: { directory } }, options);
        if (!Array.isArray(data)) return false;
        for (const shell of data) {
          if (shell.status !== 'running') complete = false;
          else running.push({ pid: shell.pid, command: shell.command, sessionId: isString(shell.metadata.sessionID) ? shell.metadata.sessionID : undefined });
        }
      }
      if (process.platform !== 'linux') return complete;
      const { pid } = await client.server.info(options);
      if (!owner.pid || !await belongsToLaunch(pid, owner.pid)) return false;
      await addDaemonCommands(pid, running);
      return complete;
    };
    const complete = await readAll().catch(() => false);
    if (running.length > 0) return { state: 'busy', commands: await withSessionTitles(client, running) };
    return answer(complete && owner === state.openCodeProcess && state.isOpenCodeReady && !state.isRestartingOpenCode ? 'idle' : 'unknown');
  } catch {
    return answer('unknown');
  }
}
