import { z } from 'zod';
import type { ToolState } from '@/lib/opencode/model';

const resultSchema = z.object({
  ok: z.literal(true), action: z.literal('setup.prepare'), data: z.object({ proposalId: z.string().uuid() }),
});
const metadataSchema = z.object({ openchamber: z.object({ ok: z.literal(true), action: z.literal('setup.prepare') }) });
export function botSetupProposalId(tool: string, state: ToolState): string | null {
  if (tool !== 'openchamber_bot_setup' || state.status !== 'completed') return null;
  let value: unknown;
  try { value = JSON.parse(state.output); }
  catch (error) { if (error instanceof SyntaxError) return null; throw error; }
  const parsed = resultSchema.safeParse(value);
  return parsed.success ? parsed.data.data.proposalId : null;
}
export function isBotSetupProposal(tool: string | undefined, state: ToolState): boolean {
  return tool === 'openchamber_bot_setup' && state.status === 'completed'
    && (metadataSchema.safeParse(state.metadata).success || botSetupProposalId(tool, state) !== null);
}
