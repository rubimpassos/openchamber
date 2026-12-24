import os from 'node:os';

import { areCloudAgentsBlocked } from '../enterprise-mode.js';
import { runGitCommand } from '../git/service.js';
import { createCheckouts } from './checkout.js';
import { createClaudeCommand } from './claude-command.js';
import { readEnvironments } from './environments.js';
import { readMainBranch } from './main-branch.js';
import { createRoutineClient } from './routine-client.js';
import { createCloudAgents } from './runtime.js';
import { createCloudAgentsStore } from './store.js';

interface CloudAgentsWiring {
  dataDir: string;
  readPath: () => string;
  readProjects: () => Promise<{ path: string }[]>;
}

export function wireCloudAgents({ dataDir, readPath, readProjects }: CloudAgentsWiring) {
  const readEnv = () => ({ ...process.env, PATH: readPath() });
  const claude = createClaudeCommand({ readEnv });
  return createCloudAgents({
    store: createCloudAgentsStore({ dataDir }),
    claude,
    routines: createRoutineClient({ claude, cwd: os.homedir() }),
    checkouts: createCheckouts({ git: runGitCommand }),
    listEnvironments: () => readEnvironments({ claude, cwd: os.homedir(), env: readEnv() }),
    listProjectDirectories: async () => (await readProjects()).map((project) => project.path),
    readMainBranch: async (repository) => {
      const octokit = await (await import('../github/octokit.js')).getOctokitOrNull('github.com');
      return octokit ? readMainBranch(octokit, repository) : null;
    },
    isBlocked: areCloudAgentsBlocked,
    machineName: os.hostname,
  });
}
