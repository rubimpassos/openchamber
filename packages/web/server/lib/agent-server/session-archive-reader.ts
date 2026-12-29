import { z } from 'zod';

import type { AgentUpstream } from './agent-upstream.js';

const sessionSchema = z.object({ data: z.object({ time: z.object({ archived: z.number().nullish() }) }) });

/**
 * The agent holds the sessions and their archive, so the front door asks it. A session that is gone is not archived.
 * Rejects while the agent cannot say.
 */
export const createAgentSessionArchiveReader = (upstream: Pick<AgentUpstream, 'fetch' | 'buildUrl'>) => async (sessionId: string): Promise<boolean> => {
  const response = await upstream.fetch(upstream.buildUrl(`/api/session/${encodeURIComponent(sessionId)}`), { signal: AbortSignal.timeout(5000) });
  if (response.status === 404) return false;
  if (!response.ok) throw new Error(`the agent answered ${response.status} when asked whether the session is archived`);
  const { data } = sessionSchema.parse(await response.json());
  return data.time.archived != null;
};
