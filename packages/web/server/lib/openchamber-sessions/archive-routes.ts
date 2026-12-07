import express from 'express';
import { OpenChamberControlError, asControlError } from '../openchamber-control/error.js';
import type { Application } from '../shared/http-contracts.js';
import { parseArchiveRequest, parseIdBatch } from './archive-request.js';
import type { createSessionArchive } from './session-archive.js';

type Payload = { readonly ids?: unknown; readonly archivedAt?: unknown };
const isPayload = (value: unknown): value is Payload => value !== null && typeof value === 'object';

export function createSessionArchiveOperations(sessionArchive: Pick<ReturnType<typeof createSessionArchive>, 'archive' | 'unarchive'>) {
  return {
    archive: async (payload: Payload = {}) => {
      const parsed = parseArchiveRequest(payload);
      if (!parsed.ok) throw new OpenChamberControlError(parsed.error, 400);
      return sessionArchive.archive(parsed.ids, parsed.archivedAt);
    },
    unarchive: async (payload: Payload = {}) => {
      const parsed = parseIdBatch(payload);
      if (!parsed.ok) throw new OpenChamberControlError(parsed.error, 400);
      return sessionArchive.unarchive(parsed.ids);
    },
  };
}

export function registerSessionArchiveRoutes(app: Application, service: ReturnType<typeof createSessionArchiveOperations>) {
  for (const action of ['archive', 'unarchive'] as const) {
    app.post(`/api/openchamber/sessions/${action}`, express.json({ limit: '1mb' }), async (req, res) => {
      try { return res.json(await service[action](isPayload(req.body) ? req.body : {})); }
      catch (error) {
        console.error(`[OpenChamberSessions] failed to ${action} sessions:`, error);
        const failure = asControlError(error, `Failed to ${action} sessions`);
        return res.status(failure.statusCode).json({ error: failure.message });
      }
    });
  }
}
