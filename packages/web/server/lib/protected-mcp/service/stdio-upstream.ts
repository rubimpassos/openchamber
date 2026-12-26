import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isString } from '../../shared/guards.js';
import type { JsonObject, JsonValue } from '../../shared/json-values.js';
import { MAX_FRAME_BYTES, ProtectedMcpError } from './contract.js';
import { prepareAwsWorkerCredentials } from './aws-worker-credentials.js';
import type { ConnectionId } from './contract.js';
import type { StdioDefinition, StoredDefinition } from './definition-types.js';
import { createLineReader } from './mcp-session.js';
import type { McpBackend } from './mcp-session.js';
import { prepareOAuthDelivery } from './oauth-delivery.js';
import type { OAuthTokenSource } from './oauth-delivery.js';
import { ensurePrivateDirectory, writePrivateFile } from './store.js';

type StdioUpstreamOptions = {
  readonly definition: Extract<StoredDefinition, { transport: 'stdio' }>;
  readonly credentials: { readonly secrets: Readonly<JsonObject>; readonly oauth?: JsonValue; readonly awsSso?: JsonValue } | null;
  readonly store: { readonly connectionDirectory: (id: ConnectionId) => Promise<string> };
  readonly resolveExecutable: (command: StdioDefinition['command']) => Promise<string>;
  readonly checkArgument?: (argument: string) => Promise<void>;
  readonly workerPath: string;
  readonly oauth?: OAuthTokenSource;
  readonly awsSsoPortalEndpoint?: string | undefined;
  readonly now?: () => number;
  readonly onStderr?: (tail: string) => void;
  readonly log?: (event: string, fields: { readonly connection: ConnectionId }) => void;
};

const STDERR_TAIL_BYTES = 64 * 1024;
const STOP_GRACE_MS = 2000;
const KILL_GRACE_MS = 5000;

const insideDirectory = (directory: string, relative: string) => {
  const target = path.resolve(directory, relative);
  if (target !== directory && !target.startsWith(`${directory}${path.sep}`)) throw new ProtectedMcpError('invalid_state_path', { status: 500 });
  return target;
};

function redactSecrets(text: string, secrets: Iterable<JsonValue | undefined>) {
  let result = text;
  for (const value of secrets) {
    if (isString(value) && value.length >= 4) result = result.split(value).join('[redacted]');
  }
  return result;
}

export async function startStdioUpstream({ definition, credentials, store, resolveExecutable, checkArgument = async () => {}, workerPath, oauth, awsSsoPortalEndpoint, now = Date.now, onStderr = () => {}, log = () => {} }: StdioUpstreamOptions): Promise<McpBackend & { readonly pid: number | undefined }> {
  const executable = await resolveExecutable(definition.stdio.command);
  for (const argument of definition.stdio.args) {
    if (isString(argument) && path.isAbsolute(argument)) await checkArgument(argument);
  }
  const directory = await store.connectionDirectory(definition.id);
  const home = path.join(directory, 'home');
  const temporary = path.join(directory, 'tmp');
  const secretsRoot = path.join(directory, 'secrets');
  await Promise.all([ensurePrivateDirectory(home), ensurePrivateDirectory(temporary), ensurePrivateDirectory(secretsRoot)]);
  const secretDirectory = await fs.mkdtemp(path.join(secretsRoot, 'session-'));
  const discardSecrets = () => fs.rm(secretDirectory, { recursive: true, force: true }).catch(() => {});

  const secrets = credentials?.secrets ?? {};
  const redactions = { ...secrets };
  let awsExpiresAt: number | undefined;
  let child: ChildProcessWithoutNullStreams;
  let delivery: Awaited<ReturnType<typeof prepareOAuthDelivery>> | null = null;
  try {
    if (definition.stdio.oauth) {
      if (!oauth) throw new ProtectedMcpError('oauth_not_configured', { status: 500 });
      delivery = await prepareOAuthDelivery({ definition, record: credentials?.oauth, oauth, secretDirectory, now });
    }
    const env: JsonObject = { PATH: workerPath, HOME: home, TMPDIR: temporary, LANG: 'C.UTF-8' };
    for (const [name, value] of Object.entries(definition.stdio.env)) {
      if (isString(value)) env[name] = value;
      else if ('secret' in value) env[name] = secrets[value.secret];
      else if ('secretFile' in value) {
        const content = secrets[value.secretFile];
        if (!isString(content)) throw new ProtectedMcpError('secret_missing', { status: 500, message: `secret_missing: ${name}` });
        const file = path.join(secretDirectory, value.secretFile);
        await writePrivateFile(file, content);
        env[name] = file;
      } else if ('oauth' in value) {
        if (!delivery) throw new ProtectedMcpError('oauth_not_configured', { status: 500, message: `oauth_not_configured: ${name}` });
        env[name] = delivery.environment(value.oauth);
      } else env[name] = insideDirectory(directory, value.state);
    }
    if (definition.stdio.awsSso) {
      const aws = await prepareAwsWorkerCredentials({
        definition: definition.stdio.awsSso, credentials: credentials?.awsSso, secretDirectory, now, portalEndpoint: awsSsoPortalEndpoint,
      });
      env.AWS_CONFIG_FILE = aws.configFile;
      env.AWS_PROFILE ??= aws.profile;
      env.AWS_MCP_PROXY_PROFILES ??= aws.profiles;
      redactions.awsSsoAccessToken = aws.accessToken;
      awsExpiresAt = aws.expiresAt;
    }
    const workerEnvironment = Object.fromEntries(Object.entries(env).map(([name, value]) => {
      if (!isString(value)) throw new ProtectedMcpError('secret_missing', { status: 500, message: `secret_missing: ${name}` });
      return [name, value] as const;
    }));
    const args = definition.stdio.args.map((argument) => (isString(argument) ? argument : insideDirectory(directory, argument.state)));
    child = spawn(executable, args, { cwd: directory, env: workerEnvironment, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', () => resolve());
      child.once('error', (error: NodeJS.ErrnoException) => reject(new ProtectedMcpError('runtime_unavailable', { status: 500, message: error.code ?? 'spawn_failed' })));
    });
  } catch (error) {
    await discardSecrets();
    throw error;
  }
  let onMessage: (message: JsonValue) => void = () => {};
  let onClose = () => {};
  let exited = false;
  let stderrTail = '';
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;

  const killGroup = (signal: NodeJS.Signals) => {
    try {
      if (child.pid === undefined) return;
      process.kill(-child.pid, signal);
    } catch { return; }
  };
  const enforceExpiry = () => {
    if (awsExpiresAt === undefined || exited) return;
    const remaining = awsExpiresAt - now();
    if (remaining <= 0) {
      killGroup('SIGKILL');
      return;
    }
    expiryTimer = setTimeout(enforceExpiry, Math.min(remaining, 2_147_483_647));
    expiryTimer.unref();
  };
  enforceExpiry();
  child.stdout.on('data', createLineReader({
    onValue: (value) => onMessage(value),
    onInvalid: () => log('worker_invalid_output', { connection: definition.id }),
    onOverflow: () => log('worker_frame_too_large', { connection: definition.id }),
  }));
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderrTail = redactSecrets(`${stderrTail}${chunk}`, [...Object.values(redactions), ...(delivery?.tokens() ?? [])]).slice(-STDERR_TAIL_BYTES);
    onStderr(stderrTail);
  });
  child.stdin.on('error', () => {});
  child.once('exit', () => {
    exited = true;
    clearTimeout(expiryTimer);
    discardSecrets();
    onClose();
  });

  const forward = (message: JsonObject) => {
    if (exited) return;
    if (child.stdin.writableLength > MAX_FRAME_BYTES * 2) {
      killGroup('SIGKILL');
      return;
    }
    child.stdin.write(`${JSON.stringify(message)}\n`);
  };
  // Requests wait for a renewed token in order, so nothing overtakes a renewal.
  let admitted = Promise.resolve();
  const admitThenForward = (message: JsonObject, renewal: NonNullable<typeof delivery>) => {
    admitted = admitted.then(() => renewal.admit(message)).then((refusal) => {
      if (refusal) onMessage(refusal);
      else forward(message);
    });
  };

  return {
    pid: child.pid,
    send(message) {
      if (exited) return;
      if (delivery) admitThenForward(message, delivery);
      else forward(message);
    },
    onMessage(callback) { onMessage = callback; },
    onClose(callback) { onClose = callback; },
    close() {
      if (exited) return;
      clearTimeout(expiryTimer);
      if (awsExpiresAt !== undefined) {
        killGroup('SIGKILL');
        return;
      }
      child.stdin.end();
      setTimeout(() => {
        if (exited) return;
        killGroup('SIGTERM');
        setTimeout(() => { if (!exited) killGroup('SIGKILL'); }, KILL_GRACE_MS).unref();
      }, STOP_GRACE_MS).unref();
    },
  };
}
