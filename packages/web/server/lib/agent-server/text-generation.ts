import { z } from 'zod';

import type { CorrectionGeneration } from '../dictation/transcript-correction.js';

const replySchema = z.object({ text: z.string() });

export const generateAgentText = async (agentFetch: typeof fetch, { system, prompt, onOverflow, timeoutMs, signal }: CorrectionGeneration) => {
  const response = await agentFetch('/api/small-model/generate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ system, prompt, onOverflow, timeoutMs }),
    signal,
  });
  if (!response.ok) throw new Error(`Agent text generation failed with ${response.status}`);
  return replySchema.parse(await response.json());
};
