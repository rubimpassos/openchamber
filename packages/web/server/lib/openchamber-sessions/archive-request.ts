import { asNonEmptyString } from '../shared/guards.js';

type Payload = { readonly ids?: unknown; readonly archivedAt?: unknown };
const MAX_ARCHIVE_BATCH = 500;
const isSafeInteger = (value: unknown): value is number => Number.isSafeInteger(value);

export const parseIdBatch = (payload: Payload): { ok: true; ids: string[] } | { ok: false; error: string } => {
  const rawIds = payload?.ids;
  if (!Array.isArray(rawIds) || rawIds.length === 0) {
    return { ok: false, error: 'ids must be a non-empty array of session ids' };
  }
  if (rawIds.length > MAX_ARCHIVE_BATCH) {
    return { ok: false, error: `ids must contain at most ${MAX_ARCHIVE_BATCH} session ids` };
  }
  const ids = [];
  for (const value of rawIds) {
    const id = asNonEmptyString(value);
    if (!id) return { ok: false, error: 'ids must contain non-empty session ids' };
    ids.push(id);
  }
  return { ok: true, ids };
};

export const parseArchiveRequest = (payload: Payload): { ok: true; ids: string[]; archivedAt: number } | { ok: false; error: string } => {
  const parsed = parseIdBatch(payload);
  if (!parsed.ok) return parsed;
  const archivedAt = payload?.archivedAt;
  if (archivedAt !== undefined && (!isSafeInteger(archivedAt) || archivedAt <= 0)) {
    return { ok: false, error: 'archivedAt must be a positive integer timestamp' };
  }
  return { ok: true, ids: parsed.ids, archivedAt: archivedAt ?? Date.now() };
};

export const parseUnarchiveRequest = (payload: Payload) => {
  const parsed = parseIdBatch(payload);
  return parsed.ok ? { ...parsed, archivedAt: null } : parsed;
};
