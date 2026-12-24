import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

import { writePrivateFileAtomic } from '../opencode/atomic-write.js';

const FILE_NAME = 'cloud-agents.json';

const environmentSchema = z.object({ id: z.string().min(1), name: z.string().min(1) });
const claudeSchema = z.object({
  routineId: z.string().min(1).nullable().catch(null),
  environments: z.array(environmentSchema).nullable().catch(null),
  environmentId: z.string().min(1).nullable().catch(null),
  model: z.string().min(1).nullable().catch(null),
  projects: z.record(z.string(), z.string().min(1)).catch({}),
  endedBranches: z.array(z.object({ gitDirectory: z.string().min(1), branch: z.string().min(1), commit: z.string().min(1) })).catch([]),
});
const EMPTY_CLAUDE: z.infer<typeof claudeSchema> = { routineId: null, environments: null, environmentId: null, model: null, projects: {}, endedBranches: [] };
const storeSchema = z.object({ enabled: z.boolean().catch(false), claude: claudeSchema.catch(EMPTY_CLAUDE) });

export type CloudAgentsState = z.infer<typeof storeSchema>;

export function createCloudAgentsStore({ dataDir }: { dataDir: string }) {
  const file = path.join(dataDir, FILE_NAME);
  let state: CloudAgentsState | null = null;

  const read = (): CloudAgentsState => {
    if (state) return state;
    let raw: string | null = null;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    state = raw === null ? { enabled: false, claude: { ...EMPTY_CLAUDE } } : storeSchema.parse(JSON.parse(raw));
    return state;
  };

  const write = (next: CloudAgentsState) => {
    fs.mkdirSync(dataDir, { recursive: true });
    writePrivateFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
    state = next;
    return next;
  };

  return {
    read,
    update: (change: Partial<Omit<CloudAgentsState, 'claude'>> & { claude?: Partial<CloudAgentsState['claude']> }) => {
      const current = read();
      return write({ ...current, ...change, claude: { ...current.claude, ...change.claude } });
    },
  };
}

export type CloudAgentsStore = ReturnType<typeof createCloudAgentsStore>;
