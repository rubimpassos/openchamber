import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';

import type { ClaudeCommand } from './claude-command.js';
import { CloudAgentError } from './contracts.js';
import type { CloudEnvironment } from './contracts.js';

const TIMEOUT_MS = 60_000;
const READ_EVERY_MS = 250;
const ENVIRONMENT_LINE = /^- (.+?) \(id: (env_\w+), kind: (\w+)\)/;

const entrySchema = z.object({
  isMeta: z.literal(true),
  message: z.object({ content: z.union([z.string(), z.array(z.object({ type: z.string(), text: z.string().optional() }))]) }),
});

const textOf = (content: z.infer<typeof entrySchema>['message']['content']) => (
  z.string().safeParse(content).data ?? z.array(z.object({ text: z.string().optional() })).parse(content).map((part) => part.text ?? '').join('\n')
);

export const parseEnvironments = (transcript: string): CloudEnvironment[] => {
  const environments = new Map<string, CloudEnvironment>();
  for (const line of transcript.split('\n')) {
    let entry;
    try {
      entry = entrySchema.safeParse(JSON.parse(line));
    } catch {
      continue;
    }
    if (!entry.success) continue;
    for (const row of textOf(entry.data.message.content).split('\n')) {
      const [, name, id, kind] = ENVIRONMENT_LINE.exec(row.trim()) ?? [];
      if (name && id && kind === 'anthropic_cloud') environments.set(id, { id, name });
    }
  }
  return [...environments.values()];
};

const findTranscript = async (projects: string, sessionId: string) => {
  for (const folder of await fs.readdir(projects).catch(() => [])) {
    const file = path.join(projects, folder, `${sessionId}.jsonl`);
    if (await fs.access(file).then(() => true, () => false)) return file;
  }
  return null;
};

const readListed = async (projects: string, sessionId: string) => {
  const file = await findTranscript(projects, sessionId);
  return file ? parseEnvironments(await fs.readFile(file, 'utf8')) : [];
};

export async function readEnvironments({ claude, cwd, env = process.env }: { claude: Pick<ClaudeCommand, 'run'>; cwd: string; env?: NodeJS.ProcessEnv }): Promise<CloudEnvironment[]> {
  const sessionId = randomUUID();
  const projects = path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  const stop = new AbortController();
  let failure: Error | null = null;
  let running = true;
  const command = claude.run(['-p', '--model', 'haiku', '--tools', '', '--session-id', sessionId, '--max-budget-usd', '0.0001', '/schedule list'], { cwd, timeoutMs: TIMEOUT_MS, signal: stop.signal })
    .then(() => undefined, (error: Error) => { failure = error; })
    .finally(() => { running = false; });
  try {
    let environments = await readListed(projects, sessionId);
    while (running && environments.length === 0) {
      await Promise.race([command, sleep(READ_EVERY_MS)]);
      environments = await readListed(projects, sessionId);
    }
    if (environments.length > 0) return environments;
    throw failure ?? new CloudAgentError('Claude Code named no cloud environment. Update it with claude update, open https://claude.ai/code once to create one, then try again', 502, 'claude_unreachable');
  } finally {
    stop.abort();
    await command;
    const file = await findTranscript(projects, sessionId);
    if (file) await fs.rm(file, { force: true });
  }
}
