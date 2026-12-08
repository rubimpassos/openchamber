import { z } from 'zod';

const recordTypeSchema = z.object({ type: z.string(), id: z.string().optional() });

export const readRecordType = (record: unknown) => {
  const parsed = recordTypeSchema.safeParse(record);
  return parsed.success ? parsed.data : null;
};

export const awaitedTurn = (records: unknown[], messageID: string | undefined) => {
  const promptIndex = records.findIndex((record) => readRecordType(record)?.id === messageID);
  const laterRecords = records.slice(0, promptIndex < 0 ? undefined : promptIndex).map(readRecordType);
  const foreignTurn = laterRecords.some((record) => record?.type === 'user' || record?.type === 'synthetic')
    || laterRecords.filter((record) => record?.type === 'idle').length > 1;
  return {
    attributed: Boolean(messageID) && !foreignTurn,
    promptFound: promptIndex >= 0,
    records: promptIndex < 0 ? [] : records.slice(0, promptIndex + 1),
  };
};
