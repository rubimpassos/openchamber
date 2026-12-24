import { z } from 'zod';
import { realIdleId } from '../dispatch-results/turns.js';

const recordTypeSchema = z.object({ type: z.string(), id: z.string().optional() });

export const readRecordType = (record: unknown) => {
  const parsed = recordTypeSchema.safeParse(record);
  return parsed.success ? parsed.data : null;
};

export const awaitedTurn = (records: unknown[], messageID: string | undefined) => {
  const newestIdle = records.map(readRecordType).find((record) => record?.type === 'idle' && record.id);
  const promptIndex = records.findIndex((record) => readRecordType(record)?.id === messageID);
  const laterRecords = records.slice(0, promptIndex < 0 ? undefined : promptIndex).map(readRecordType);
  // The idle that only ends a compaction resolves to the turn's own boundary.
  const endedTurns = new Set(laterRecords.flatMap((record) => (record?.type === 'idle' && record.id ? [realIdleId(records, record.id)] : [])));
  const foreignTurn = laterRecords.some((record) => record?.type === 'user' || record?.type === 'synthetic') || endedTurns.size > 1;
  return {
    attributed: Boolean(messageID) && !foreignTurn,
    promptFound: promptIndex >= 0,
    // OpenCode admits a prompt sent while it compacts, and records it after the compaction.
    behindCompaction: promptIndex < 0 && newestIdle?.id !== undefined && realIdleId(records, newestIdle.id) !== newestIdle.id,
    records: promptIndex < 0 ? [] : records.slice(0, promptIndex + 1),
  };
};
