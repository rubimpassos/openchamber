import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { z } from 'zod';

import type { ClaudeCommand } from './claude-command.js';
import { CloudAgentError } from './contracts.js';

const CALL_TIMEOUT_MS = 60_000;
const IDLE_CLOSE_MS = 60_000;

const replySchema = z.object({
  id: z.number(),
  result: z.object({ isError: z.boolean().optional(), content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional() }).optional(),
  error: z.object({ message: z.string() }).optional(),
});
const answerSchema = z.object({ status: z.number(), json: z.string().default('{}'), summary: z.string().default('') });
const bodySchema = z.record(z.string(), z.unknown());

type Reply = z.infer<typeof replySchema>;
type ServerRequest =
  | { method: 'initialize'; params: { protocolVersion: string; capabilities: Record<string, never>; clientInfo: { name: string; version: string } } }
  | { method: 'tools/call'; params: { name: 'RemoteTrigger'; arguments: RoutineCall } };

export interface RoutineAnswer {
  status: number;
  body: z.infer<typeof bodySchema>;
  log: string;
}

export type RoutineCall =
  | { action: 'create'; body: object }
  | { action: 'update'; trigger_id: string; body: object }
  | { action: 'run'; trigger_id: string }
  | { action: 'get_run_log'; session_id: string };

const unreachable = (reason: string) => new CloudAgentError(`Claude Code could not reach its cloud: ${reason}`, 502, 'claude_unreachable');

const parseLine = (line: string): Reply | null => {
  try {
    return replySchema.safeParse(JSON.parse(line)).data ?? null;
  } catch {
    return null;
  }
};

class Connection {
  private readonly pending = new Map<number, { resolve: (reply: Reply) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private nextId = 0;
  private readonly child: ChildProcessWithoutNullStreams;
  private stderr = '';
  closed = false;

  constructor(child: ChildProcessWithoutNullStreams) {
    this.child = child;
    createInterface({ input: child.stdout }).on('line', (line) => {
      const reply = parseLine(line);
      const waiting = reply && this.pending.get(reply.id);
      if (!reply || !waiting) return;
      this.pending.delete(reply.id);
      clearTimeout(waiting.timer);
      waiting.resolve(reply);
    });
    child.stderr.on('data', (chunk: Buffer) => { this.stderr = `${this.stderr}${chunk.toString('utf8')}`.slice(-400); });
    child.stdin.on('error', () => undefined);
    child.on('error', (error) => this.end(error.message));
    child.on('exit', () => this.end(this.stderr.trim() || 'claude mcp serve stopped'));
  }

  private end(reason: string) {
    this.closed = true;
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(unreachable(reason));
    }
    this.pending.clear();
  }

  notify(method: string) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`);
  }

  request(call: ServerRequest) {
    const id = ++this.nextId;
    return new Promise<Reply>((resolve, reject) => {
      if (this.closed) {
        reject(unreachable(this.stderr.trim() || 'claude mcp serve stopped'));
        return;
      }
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(unreachable('no answer in time'));
      }, CALL_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...call })}\n`);
    });
  }

  close() {
    this.end('closed');
    this.child.kill();
  }
}

export function createRoutineClient({ claude, cwd }: { claude: Pick<ClaudeCommand, 'prepare'>; cwd: string }) {
  let connecting: Promise<Connection> | null = null;
  let idle: NodeJS.Timeout | null = null;
  let active = 0;

  const open = async () => {
    const { command, args, options } = claude.prepare(['mcp', 'serve']);
    const connection = new Connection(spawn(command, args, { ...options, cwd }));
    try {
      await connection.request({
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'openchamber', version: '1' } },
      });
      connection.notify('notifications/initialized');
      return connection;
    } catch (error) {
      connection.close();
      throw error;
    }
  };

  const connect = () => {
    const previous = connecting;
    connecting = (async () => {
      const current = await previous?.catch(() => null);
      return current && !current.closed ? current : open();
    })();
    return connecting;
  };

  const close = () => {
    if (idle) clearTimeout(idle);
    idle = null;
    const closing = connecting;
    connecting = null;
    void closing?.then((connection) => connection.close(), () => undefined);
  };

  const call = async (input: RoutineCall): Promise<RoutineAnswer> => {
    if (idle) clearTimeout(idle);
    idle = null;
    active += 1;
    try {
      const reply = await (await connect()).request({ method: 'tools/call', params: { name: 'RemoteTrigger', arguments: input } });
      const text = reply.result?.content?.find((part) => part.type === 'text')?.text ?? '';
      if (reply.error || reply.result?.isError) throw unreachable((reply.error?.message ?? text).slice(0, 400));
      try {
        const answer = answerSchema.parse(JSON.parse(text));
        return { status: answer.status, body: bodySchema.parse(JSON.parse(answer.json)), log: answer.summary };
      } catch {
        throw unreachable('an unexpected answer. Update Claude Code with: claude update');
      }
    } finally {
      active -= 1;
      if (active === 0) {
        idle = setTimeout(close, IDLE_CLOSE_MS);
        idle.unref();
      }
    }
  };

  return { call, close };
}

export type RoutineClient = ReturnType<typeof createRoutineClient>;
