import express from 'express';
import { asNonEmptyString } from '../shared/guards.js';
import { asControlError } from '../openchamber-control/error.js';
import { parseArchiveRequest, parseUnarchiveRequest } from '../openchamber-sessions/archive-request.js';
import type { Router } from '../shared/http-contracts.js';
import { mapArchiveBatch } from '../openchamber-sessions/session-archive.js';
import { requestAgentArchive } from '../openchamber-sessions/agent-archive.js';
import type { ArchiveBatchResult } from '../openchamber-sessions/agent-archive.js';
import { forwardRequestHeaders, requestedDirectories } from '../spaces/dispatcher.js';
import type { AgentUpstream } from './agent-upstream.js';
import { AgentUpstreamError } from './agent-upstream.js';
import type { createSplitBotOwner } from '../bots/split-owner.js';

export type MainSessionArchive = Pick<ReturnType<typeof createSplitBotOwner>, 'mainFor' | 'archiveMainSession'>;
type Target = { readonly kind: 'main' | 'ordinary' | 'failed'; readonly id: string };
type Group = { readonly kind: 'ordinary'; readonly ids: string[] }
  | { readonly kind: 'main' | 'failed'; readonly ids: [string] };
type Payload = { readonly ids?: unknown; readonly archivedAt?: unknown; readonly directory?: unknown };
const isPayload = (value: unknown): value is Payload => value !== null && typeof value === 'object';

export function createFrontDoorSessionArchive(options: {
  readonly upstream: AgentUpstream;
  readonly owner: MainSessionArchive;
  readonly isSpaceSession: (id: string) => boolean;
}): Router {
  const router = express.Router();
  router.post(['/api/openchamber/sessions/archive', '/api/openchamber/sessions/unarchive'],
    express.json({ limit: '1mb' }), express.urlencoded({ extended: true, limit: '50mb' }), async (req, res) => {
      const payload = isPayload(req.body) ? req.body : {};
      const restoring = req.path.toLowerCase().endsWith('/unarchive');
      const parsed = restoring ? parseUnarchiveRequest(payload) : parseArchiveRequest(payload);
      if (!parsed.ok) return res.status(400).json({ error: parsed.error });
      const archivedAt = parsed.archivedAt;
      const directories: string[] = [];
      for (const directory of requestedDirectories(req, new URL(req.originalUrl ?? req.url, 'http://localhost'))) {
        if (typeof directory !== 'string') return res.status(400).json({ error: 'A directory must be a string' });
        directories.push(directory);
      }
      const bodyDirectory = asNonEmptyString(payload.directory);
      if (bodyDirectory) directories.push(bodyDirectory);
      const headers = forwardRequestHeaders(req.headers, '', options.upstream.host);
      try {
        const targets = await mapArchiveBatch(parsed.ids, async (id): Promise<Target> => {
          if (options.isSpaceSession(id)) return { kind: 'failed', id };
          try { return { kind: await options.owner.mainFor(id) ? 'main' : 'ordinary', id }; }
          catch { return { kind: 'failed', id }; }
        });
        const groups: Group[] = [];
        for (const target of targets) {
          const previous = groups.at(-1);
          if (target.kind === 'ordinary' && previous?.kind === 'ordinary') previous.ids.push(target.id);
          else groups.push({ kind: target.kind, ids: [target.id] });
        }
        const apply = async (group: Group): Promise<ArchiveBatchResult> => {
          switch (group.kind) {
            case 'ordinary': return requestAgentArchive(options.upstream, { ids: group.ids, archivedAt }, { headers });
            case 'failed': return { applied: [], failedIds: group.ids };
            case 'main': {
              const id = group.ids[0];
              return await options.owner.archiveMainSession(id, { archivedAt, directories }) === true
                ? { applied: [id], failedIds: [] } : { applied: [], failedIds: [id] };
            }
            default: return group satisfies never;
          }
        };
        const results = await mapArchiveBatch(groups, async (group) => {
          try { return await apply(group); }
          catch (error) {
            if (groups.length === 1 && group.kind === 'ordinary') throw error;
            return { applied: [], failedIds: group.ids };
          }
        });
        const applied = results.flatMap((result) => result.applied);
        const failedIds = results.flatMap((result) => result.failedIds);
        return res.json(restoring
          ? { restored: applied.map((id) => ({ id, archivedAt: null })), failedIds }
          : { archived: applied.map((id) => ({ id, archivedAt })), failedIds });
      } catch (error) {
        if (error instanceof AgentUpstreamError) {
          return res.status(error.code === 'agent_session_expired' ? 503 : 502).json({ error: error.code, code: error.code });
        }
        const failure = asControlError(error, 'The Agent archive operation failed');
        return res.status(failure.statusCode).json({ error: failure.message });
      }
    });
  return router;
}
