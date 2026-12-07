import { z } from 'zod';
import { AgentUpstreamError, readBoundedBody } from '../agent-server/agent-upstream.js';
import type { AgentRequestOptions } from '../agent-server/agent-upstream.js';
import type { BotUpstream } from '../agent-server/bot-services.types.js';
import { OpenChamberControlError } from '../openchamber-control/error.js';

export type ArchiveBatch = { readonly ids: string[]; readonly archivedAt: number | null };
export type ArchiveBatchResult = { readonly applied: string[]; readonly failedIds: string[] };
const archivedReply = z.object({
  archived: z.array(z.object({ id: z.string(), archivedAt: z.number() })), failedIds: z.array(z.string()),
});
const restoredReply = z.object({
  restored: z.array(z.object({ id: z.string(), archivedAt: z.null() })), failedIds: z.array(z.string()),
});

export async function requestAgentArchive(upstream: BotUpstream, batch: ArchiveBatch,
  options: Pick<AgentRequestOptions, 'headers' | 'signal'> = {}): Promise<ArchiveBatchResult> {
  const restoring = batch.archivedAt === null;
  const headers = { ...options.headers, 'content-type': 'application/json' };
  delete headers['content-length'];
  delete headers['transfer-encoding'];
  delete headers['content-encoding'];
  const response = await upstream.request({
    ...options, headers, method: 'POST',
    path: `/api/openchamber/sessions/${restoring ? 'unarchive' : 'archive'}`,
    body: JSON.stringify(restoring ? { ids: batch.ids } : { ids: batch.ids, archivedAt: batch.archivedAt }),
  });
  const text = await readBoundedBody(response, 4 * 1024 * 1024);
  if (response.statusCode < 200 || response.statusCode >= 300) {
    throw new OpenChamberControlError('The Agent archive operation failed', response.statusCode);
  }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new AgentUpstreamError('agent_invalid_response');
  }
  const parsed = restoring ? restoredReply.safeParse(raw) : archivedReply.safeParse(raw);
  if (!parsed.success) throw new AgentUpstreamError('agent_invalid_response');
  const entries = 'restored' in parsed.data ? parsed.data.restored : parsed.data.archived;
  if (entries.some((entry) => entry.archivedAt !== batch.archivedAt)) throw new AgentUpstreamError('agent_invalid_response');
  const remaining = new Map<string, number>();
  for (const id of batch.ids) remaining.set(id, (remaining.get(id) ?? 0) + 1);
  for (const id of [...entries.map((entry) => entry.id), ...parsed.data.failedIds]) {
    const count = remaining.get(id) ?? 0;
    if (count === 0) throw new AgentUpstreamError('agent_invalid_response');
    remaining.set(id, count - 1);
  }
  if ([...remaining.values()].some((count) => count !== 0)) throw new AgentUpstreamError('agent_invalid_response');
  return { applied: entries.map((entry) => entry.id), failedIds: parsed.data.failedIds };
}
