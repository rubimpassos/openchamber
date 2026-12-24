import { execFile } from 'node:child_process';
import { z } from 'zod';

import { findExecutableOnPath } from '../tunnels/executable-search.js';
import { CloudAgentError } from './contracts.js';

const STATUS_TIMEOUT_MS = 15_000;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

const statusSchema = z.object({
  loggedIn: z.boolean(),
  authMethod: z.string().optional().catch(undefined),
  email: z.string().optional().catch(undefined),
  subscriptionType: z.string().optional().catch(undefined),
});

type ClaudeSignIn =
  | { state: 'missing' | 'signed-out' | 'unsupported' }
  | { state: 'unreachable'; reason: string }
  | { state: 'ready'; account: string | null; plan: string | null };

export interface ClaudeCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

export interface ClaudeCommandOptions {
  cwd?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export function createClaudeCommand({ readEnv }: { readEnv: () => NodeJS.ProcessEnv }) {
  const prepare = (args: string[]) => {
    const env = readEnv();
    const { ANTHROPIC_API_KEY: _key, ANTHROPIC_AUTH_TOKEN: _token, ...rest } = env;
    const command = findExecutableOnPath('claude', { env });
    if (!command) throw new CloudAgentError('Claude Code is not installed on this computer. Install it from https://code.claude.com and sign in with: claude auth login', 409, 'claude_missing');
    if (!/\.(cmd|bat)$/i.test(command)) return { command, args, options: { env: rest, windowsHide: true } };
    const quoted = args.map((arg) => `"${arg}"`);
    return { command: `"${command}"`, args: quoted, options: { env: rest, windowsHide: true, shell: true } };
  };

  const run = (given: string[], { cwd, timeoutMs, signal }: ClaudeCommandOptions) => new Promise<ClaudeCommandResult>((resolve, reject) => {
    const { command, args, options } = prepare(given);
    const child = execFile(command, args, { ...options, cwd, timeout: timeoutMs, signal, maxBuffer: MAX_OUTPUT_BYTES }, (error, stdout, stderr) => {
      if (error && child.exitCode === null) reject(new CloudAgentError(`Claude Code did not answer: ${error.message}`, 502, 'claude_unreachable'));
      else resolve({ stdout, stderr, exitCode: child.exitCode });
    });
    child.stdin?.end();
  });

  const signIn = async (): Promise<ClaudeSignIn> => {
    let output: ClaudeCommandResult;
    try {
      output = await run(['auth', 'status', '--json'], { timeoutMs: STATUS_TIMEOUT_MS });
    } catch (error) {
      if (!(error instanceof CloudAgentError)) throw error;
      return error.code === 'claude_missing' ? { state: 'missing' } : { state: 'unreachable', reason: error.message };
    }
    let status: z.infer<typeof statusSchema>;
    try {
      status = statusSchema.parse(JSON.parse(output.stdout));
    } catch {
      return { state: 'unreachable', reason: 'Claude Code gave an unexpected answer about its sign-in. Update it with: claude update' };
    }
    if (!status.loggedIn) return { state: 'signed-out' };
    if (status.authMethod !== undefined && status.authMethod !== 'claude.ai') return { state: 'unsupported' };
    return { state: 'ready', account: status.email ?? null, plan: status.subscriptionType ?? null };
  };

  return { prepare, run, signIn };
}

export type ClaudeCommand = ReturnType<typeof createClaudeCommand>;
