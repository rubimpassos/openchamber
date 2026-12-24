import { z } from 'zod';

import { runtimeFetch } from '@/lib/runtime-fetch';

const PATH = '/api/cloud-agents';

const choicesSchema = z.object({
  enabled: z.boolean(),
  environments: z.array(z.object({ id: z.string(), name: z.string() })).nullable(),
  environmentId: z.string().nullable(),
  model: z.string().nullable(),
});
const settingsSchema = choicesSchema.extend({
  signIn: z.union([
    z.object({ state: z.enum(['missing', 'signed-out', 'unsupported']) }),
    z.object({ state: z.literal('unreachable'), reason: z.string() }),
    z.object({ state: z.literal('ready'), account: z.string().nullable() }),
  ]),
});
const projectSchema = z.object({
  directory: z.string(),
  repository: z.string(),
  environmentId: z.string().nullable(),
  reachable: z.boolean().nullable(),
  mainBranch: z.object({ name: z.string(), protected: z.boolean().nullable() }).nullable(),
});
const projectsSchema = z.object({ projects: z.array(projectSchema) });
const errorSchema = z.object({ error: z.string(), code: z.string().optional() });

export type CloudAgentsChoices = z.infer<typeof choicesSchema>;
export type CloudAgentsSettings = z.infer<typeof settingsSchema>;
export type CloudProject = z.infer<typeof projectSchema>;
export type CloudAgentsChange = {
  enabled?: boolean;
  environmentId?: string;
  model?: string | null;
  project?: { directory: string; environmentId: string | null };
};

export class CloudAgentsRequestError extends Error {
  readonly code: string | undefined;

  constructor(message: string, code: string | undefined) {
    super(message);
    this.name = 'CloudAgentsRequestError';
    this.code = code;
  }
}

async function request<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const response = await runtimeFetch(path, {
    ...init,
    headers: init?.body == null ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
  });
  if (response.ok) return schema.parse(await response.json());
  const refusal = errorSchema.safeParse(await response.json().catch(() => null)).data;
  throw new CloudAgentsRequestError(refusal?.error ?? `Cloud agents request failed (${response.status})`, refusal?.code);
}

export const readCloudAgents = (signal?: AbortSignal) => request(PATH, settingsSchema, { signal });
export const changeCloudAgents = (change: CloudAgentsChange) => request(PATH, choicesSchema, { method: 'PUT', body: JSON.stringify(change) });
export const refreshCloudEnvironments = () => request(`${PATH}/environments`, choicesSchema, { method: 'POST' });
export const readCloudProjects = async (signal?: AbortSignal) => (await request(`${PATH}/projects`, projectsSchema, { signal })).projects;
