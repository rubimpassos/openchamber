import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';

import type { ClaudeCommand } from './claude-command.js';
import type { Checkouts, CloudRepository, RunBranch } from './checkout.js';
import { runBranchOf } from './checkout.js';
import { CloudAgentError } from './contracts.js';
import type { CloudEnvironment } from './contracts.js';
import type { MainBranch } from './main-branch.js';
import type { RoutineAnswer, RoutineClient } from './routine-client.js';
import { readRunLog } from './run-log.js';
import type { CloudAgentsStore } from './store.js';
import { buildTaskPrompt } from './task-prompt.js';

export const CLOUD_BLOCKED_ERROR = "Your organization's policy keeps sessions on this computer: agents cannot send work to a cloud.";
const OFF_ERROR = 'Claude Code cloud is off. The user turns it on in Settings > Machines';
const SIGN_IN_ERROR = 'Claude Code on this computer is not signed in with a claude.ai account. The user signs in with: claude auth login';
const MODEL_ALIASES = ['opus', 'sonnet', 'haiku'];
const TOOLS = ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Task'];
const DAY_MS = 24 * 60 * 60_000;
const MAX_ENDED_BRANCHES = 20;

const text = z.string().trim().min(1);
const runInputSchema = z.object({
  prompt: text,
  title: text.max(80),
  environment: text.nullish(),
  model: text.nullish(),
  returnFiles: z.boolean().nullish(),
  allowUncommitted: z.boolean().nullish(),
});
const settingsChangeSchema = z.object({
  enabled: z.boolean().optional(),
  environmentId: z.string().min(1).optional(),
  model: z.string().min(1).nullable().optional(),
  project: z.object({ directory: z.string().min(1), environmentId: z.string().min(1).nullable() }).optional(),
});
const refusalSchema = z.object({ error: z.object({ message: z.string(), sub_reason: z.string().optional() }) });
const triggerSchema = z.object({ trigger: z.object({ id: z.string().min(1) }) });
const startedSchema = z.object({ session_id: z.string().min(1) });
const runStateSchema = z.object({
  runId: z.string().min(1),
  gitDirectory: z.string().min(1),
  branch: z.string().min(1),
  commit: z.string().min(1),
  returnFiles: z.boolean(),
  pushed: z.boolean(),
});

export type CloudRunState = z.infer<typeof runStateSchema>;

export interface CloudLaunch {
  title: string;
  args: { url: string; environment: string; model: string };
  state: CloudRunState;
}

export type CloudCheck =
  | { kind: 'running' }
  | { kind: 'finished'; report: string };

export interface CloudAgentsOptions {
  store: CloudAgentsStore;
  claude: Pick<ClaudeCommand, 'signIn'>;
  routines: RoutineClient;
  checkouts: Checkouts;
  listEnvironments: () => Promise<CloudEnvironment[]>;
  listProjectDirectories: () => Promise<string[]>;
  readMainBranch: (repository: CloudRepository) => Promise<MainBranch | null>;
  isBlocked: () => boolean;
  machineName: () => string;
  now?: () => number;
  warn?: (message: string) => void;
}

const parseInput = <Schema extends z.ZodType>(schema: Schema, value: Parameters<Schema['safeParse']>[0]): z.output<Schema> => {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new CloudAgentError(`${issue?.path.join('.') || 'input'}: ${issue?.message ?? 'not valid'}`, 400, 'invalid');
};

const urlOfRun = (runId: string) => `https://claude.ai/code/${runId.replace(/^cse_/, 'session_')}`;

const readModel = (requested: string | null | undefined) => {
  if (!requested) return null;
  const model = requested.replace(/^anthropic\//, '').toLowerCase();
  if (MODEL_ALIASES.includes(model) || /^claude-[a-z0-9.-]+$/.test(model)) return model;
  throw new CloudAgentError(`Claude Code cloud runs Claude models only: ${MODEL_ALIASES.join(', ')} or a claude- model id, not ${requested}`, 400, 'invalid');
};

const refusalOf = (answer: RoutineAnswer, repository: CloudRepository) => {
  const refusal = refusalSchema.safeParse(answer.body).data?.error;
  if (refusal?.sub_reason === 'repo_access_denied') {
    const slug = `${repository.owner}/${repository.name}`;
    return new CloudAgentError(`Claude cannot reach ${slug} on GitHub. The user connects it by running /web-setup in Claude Code on this computer, or by adding ${slug} to the Claude app at https://github.com/apps/claude`, 409, 'repository_access');
  }
  const reason = refusal?.message ?? `it answered ${answer.status}`;
  if (answer.status === 429) return new CloudAgentError(`Claude Code cloud takes no more runs for now: ${reason}`, 429, 'limit');
  return new CloudAgentError(`Claude Code cloud refused the run: ${reason}`, 502, 'refused');
};

export function createCloudAgents({ store, claude, routines, checkouts, listEnvironments, listProjectDirectories, readMainBranch, isBlocked, machineName, now = Date.now, warn = console.warn }: CloudAgentsOptions) {
  let firing: Promise<void> = Promise.resolve();
  const reachable = new Set<string>();

  const assertAllowed = () => {
    if (isBlocked()) throw new CloudAgentError(CLOUD_BLOCKED_ERROR, 403, 'enterprise_mode');
  };
  const isOn = () => !isBlocked() && store.read().enabled;
  const requireOn = () => {
    assertAllowed();
    if (!store.read().enabled) throw new CloudAgentError(OFF_ERROR, 409, 'off');
  };
  const requireSignIn = async () => {
    const signIn = await claude.signIn();
    if (signIn.state === 'missing') throw new CloudAgentError('Claude Code is not installed on this computer', 409, 'claude_missing');
    if (signIn.state === 'unreachable') throw new CloudAgentError(signIn.reason, 502, 'claude_unreachable');
    if (signIn.state !== 'ready') throw new CloudAgentError(SIGN_IN_ERROR, 409, 'claude_signed_out');
  };

  const refreshEnvironments = async () => {
    assertAllowed();
    await requireSignIn();
    const environments = await listEnvironments();
    const { environmentId } = store.read().claude;
    const kept = environments.some((environment) => environment.id === environmentId) ? environmentId : environments[0]?.id ?? null;
    store.update({ claude: { environments, environmentId: kept } });
    return environments;
  };

  const knownEnvironments = async () => store.read().claude.environments ?? refreshEnvironments();

  const environmentFor = async (requested: string | null | undefined, repository: CloudRepository): Promise<CloudEnvironment> => {
    const matches = (environments: CloudEnvironment[]) => {
      const { projects, environmentId } = store.read().claude;
      const wanted = requested ?? projects[repository.identity] ?? environmentId;
      return environments.find((environment) => environment.id === wanted)
        ?? environments.find((environment) => environment.name.toLowerCase() === wanted?.toLowerCase());
    };
    const found = matches(await knownEnvironments()) ?? matches(await refreshEnvironments());
    if (found) return found;
    const names = (await knownEnvironments()).map((environment) => environment.name).join(', ');
    throw new CloudAgentError(`There is no cloud environment ${requested ?? 'chosen for this project'}. Environments: ${names}`, 400, 'invalid');
  };

  const routineBody = (prompt: string, environmentId: string, model: string | null, repository: CloudRepository, revision?: string) => ({
    name: `OpenChamber (${machineName()})`,
    clear_mcp_connections: true,
    job_config: {
      ccr: {
        environment_id: environmentId,
        session_context: {
          ...(model && { model }),
          sources: [{ git_repository: { url: `https://github.com/${repository.owner}/${repository.name}`, ...(revision && { revision }) } }],
          allowed_tools: TOOLS,
        },
        events: [{ data: { uuid: randomUUID(), session_id: '', type: 'user', parent_tool_use_id: null, message: { role: 'user', content: prompt } } }],
      },
    },
  });

  const writeRoutine = async (body: ReturnType<typeof routineBody>, repository: CloudRepository) => {
    const { routineId } = store.read().claude;
    if (routineId) {
      const updated = await routines.call({ action: 'update', trigger_id: routineId, body });
      if (updated.status === 200) {
        reachable.add(repository.identity);
        return routineId;
      }
      if (updated.status !== 404) throw refusalOf(updated, repository);
    }
    const created = await routines.call({ action: 'create', body: { ...body, enabled: false, run_once_at: new Date(now() + DAY_MS).toISOString() } });
    const parsed = triggerSchema.safeParse(created.body);
    if (created.status >= 300 || !parsed.success) throw refusalOf(created, repository);
    store.update({ claude: { routineId: parsed.data.trigger.id } });
    reachable.add(repository.identity);
    return parsed.data.trigger.id;
  };

  const serialized = <Result>(step: () => Promise<Result>) => {
    const run = firing.then(step);
    firing = run.then(() => undefined, () => undefined);
    return run;
  };

  const canReach = (repository: CloudRepository) => serialized(async () => {
    if (reachable.has(repository.identity)) return true;
    const { environmentId } = store.read().claude;
    if (!environmentId) return null;
    try {
      await writeRoutine(routineBody('Answer: ready.', environmentId, null, repository), repository);
      return true;
    } catch (error) {
      if (error instanceof CloudAgentError && error.code === 'repository_access') return false;
      warn(`[cloud-agents] access to ${repository.identity} could not be checked: ${error instanceof Error ? error.message : error}`);
      return null;
    }
  });

  const rememberBranch = ({ gitDirectory, branch, commit }: RunBranch) => {
    store.update({ claude: { endedBranches: [...store.read().claude.endedBranches, { gitDirectory, branch, commit }].slice(-MAX_ENDED_BRANCHES) } });
  };

  const removeEndedBranches = async () => {
    for (const run of store.read().claude.endedBranches) {
      try {
        await checkouts.removeUnusedBranch(run);
        store.update({ claude: { endedBranches: store.read().claude.endedBranches.filter(({ branch }) => branch !== run.branch) } });
      } catch (error) {
        warn(`[cloud-agents] ${error instanceof Error ? error.message : error}`);
      }
    }
  };

  const launch = async (directory: string, rawInput: Parameters<typeof runInputSchema.safeParse>[0]): Promise<CloudLaunch> => {
    requireOn();
    const input = parseInput(runInputSchema, rawInput);
    const model = readModel(input.model ?? store.read().claude.model);
    await requireSignIn();
    const environment = await environmentFor(input.environment, await checkouts.requireRepository(directory));
    const branch = runBranchOf(randomBytes(4).toString('hex'));
    const returnFiles = input.returnFiles === true;
    const { repository, commit, gitDirectory, pushed } = await checkouts.prepare(directory, branch, input.allowUncommitted === true);
    let answerLost = false;
    try {
      const body = routineBody(buildTaskPrompt({ task: input.prompt, commit, branch, returnFiles }), environment.id, model, repository, commit);
      const runId = await serialized(async () => {
        const trigger_id = await writeRoutine(body, repository);
        const answer = await routines.call({ action: 'run', trigger_id }).catch((error: Error) => {
          answerLost = true;
          throw new CloudAgentError(`${error.message}. The task may have started all the same: look for it at https://claude.ai/code before you send it again`, 502, 'claude_unreachable');
        });
        const started = startedSchema.safeParse(answer.body);
        if (answer.status !== 200 || !started.success) throw refusalOf(answer, repository);
        return started.data.session_id;
      });
      return {
        title: input.title,
        args: { url: urlOfRun(runId), environment: environment.name, model: model ?? 'default' },
        state: { runId, gitDirectory, branch, commit, returnFiles, pushed },
      };
    } catch (error) {
      if (pushed) rememberBranch({ gitDirectory, branch, commit });
      if (!answerLost) await removeEndedBranches();
      throw error;
    }
  };

  const filesLine = async (run: CloudRunState) => {
    const { branch, commit } = run;
    let tip;
    try {
      tip = await checkouts.tipOf(run);
    } catch (error) {
      return `Whether it pushed files could not be checked, they would be on the branch ${branch}: ${error instanceof Error ? error.message : error}`;
    }
    if (tip === null || tip === commit) return 'It pushed no files.';
    return `Its files are on the branch ${branch}: git fetch origin ${branch}, then git diff --stat ${commit} FETCH_HEAD. Delete the branch on GitHub once you have them.`;
  };

  const check = async (rawState: Parameters<typeof runStateSchema.safeParse>[0]): Promise<CloudCheck> => {
    assertAllowed();
    const state = runStateSchema.parse(rawState);
    const answer = await routines.call({ action: 'get_run_log', session_id: state.runId });
    if (answer.status === 404) return { kind: 'finished', report: 'The cloud session was deleted before it finished.' };
    if (answer.status !== 200) throw new CloudAgentError(`The run could not be read: Claude Code cloud answered ${answer.status}`, 502, 'refused');
    const run = readRunLog(answer.log);
    if (run.kind === 'running') return run;
    const files = state.returnFiles ? await filesLine(state) : null;
    return { kind: 'finished', report: [run.ok ? run.report : `The run failed: ${run.report}`, files, run.note].filter(Boolean).join('\n\n') };
  };

  const release = async (rawState: Parameters<typeof runStateSchema.safeParse>[0]) => {
    const state = runStateSchema.safeParse(rawState).data;
    try {
      if (state?.pushed) rememberBranch(state);
      await removeEndedBranches();
    } catch (error) {
      warn(`[cloud-agents] the branches of ended runs could not be saved: ${error instanceof Error ? error.message : error}`);
    }
  };

  const describe = () => {
    if (!isOn()) return null;
    const { environments, environmentId } = store.read().claude;
    return {
      name: 'Claude Code cloud',
      use: 'cloud.run',
      environments: (environments ?? []).map((environment) => environment.name),
      defaultEnvironment: environments?.find((environment) => environment.id === environmentId)?.name ?? null,
      models: MODEL_ALIASES,
    };
  };

  const choices = () => {
    const { enabled, claude: { environments, environmentId, model } } = store.read();
    return { enabled, environments, environmentId, model };
  };

  const settings = async () => {
    assertAllowed();
    return { ...choices(), signIn: await claude.signIn() };
  };

  const rereadEnvironments = async () => {
    await refreshEnvironments();
    return choices();
  };

  const projects = async () => {
    assertAllowed();
    const found = new Map<string, { directory: string; repository: CloudRepository }>();
    await Promise.all((await listProjectDirectories()).map(async (directory) => {
      const repository = await checkouts.repositoryOf(directory);
      if (repository && !found.has(repository.identity)) found.set(repository.identity, { directory, repository });
    }));
    const { projects: chosen } = store.read().claude;
    const listed = await Promise.all([...found.values()].map(async ({ directory, repository }) => {
      const [canClone, mainBranch] = await Promise.all([canReach(repository), readMainBranch(repository).catch(() => null)]);
      return { directory, repository: `${repository.owner}/${repository.name}`, environmentId: chosen[repository.identity] ?? null, reachable: canClone, mainBranch };
    }));
    return listed.sort((left, right) => left.repository.localeCompare(right.repository));
  };

  const change = async (rawChange: Parameters<typeof settingsChangeSchema.safeParse>[0]) => {
    assertAllowed();
    const { enabled, project, ...rest } = parseInput(settingsChangeSchema, rawChange);
    if (enabled === true) {
      await requireSignIn();
      await knownEnvironments();
    }
    const chosen = { ...store.read().claude.projects };
    if (project) {
      const repository = await checkouts.requireRepository(project.directory);
      if (project.environmentId) chosen[repository.identity] = project.environmentId;
      else delete chosen[repository.identity];
    }
    store.update({
      ...(enabled !== undefined && { enabled }),
      claude: {
        ...(rest.environmentId !== undefined && { environmentId: rest.environmentId }),
        ...(rest.model !== undefined && { model: readModel(rest.model) }),
        projects: chosen,
      },
    });
    return choices();
  };

  return { isOn, launch, check, release, describe, settings, projects, change, rereadEnvironments, close: routines.close };
}

export type CloudAgents = ReturnType<typeof createCloudAgents>;
