import { z } from 'zod';

import { CONVERSATION_ONLY_REWIND_CAPABILITY } from '../opencode/server-capabilities.js';
import type { AgentUpstream } from './agent-upstream.js';

const versionSchema = z.object({
  compatibility: z.object({ capabilities: z.array(z.string()), pendingCapabilities: z.array(z.string()) }),
});

/** OpenCode runs beside the agent, so only the agent knows what its rewind can do. */
export const createAgentRewindSupportReader = (upstream: Pick<AgentUpstream, 'json'>) => async (): Promise<boolean | undefined> => {
  const { compatibility } = versionSchema.parse(await upstream.json('/api/version', { timeoutMs: 5000 }));
  if (compatibility.pendingCapabilities.includes(CONVERSATION_ONLY_REWIND_CAPABILITY)) return undefined;
  return compatibility.capabilities.includes(CONVERSATION_ONLY_REWIND_CAPABILITY);
};
