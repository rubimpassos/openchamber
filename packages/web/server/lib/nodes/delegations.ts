import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { z } from 'zod';

import { NODE_ID, readJson, writePrivate } from './registry.js';

const recipientSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('session'), sessionId: z.string().min(1) }),
  z.object({ kind: z.literal('workflow-agent'), runId: z.string().min(1), agentKey: z.string().min(1) }),
]);

const delegationSchema = z.object({
  sessionId: z.string().min(1),
  nodeId: z.string().regex(NODE_ID),
  parentSessionId: z.string().min(1),
  recipient: recipientSchema,
  title: z.string().optional(),
  createdAt: z.string(),
  closedAt: z.string().nullable(),
  owned: z.literal(false).optional(),
  returnResult: z.literal(false).optional(),
});

const fileSchema = z.object({ version: z.literal(1), delegations: z.array(z.unknown()) });

type DelegationRecord = z.infer<typeof delegationSchema>;

const CLOSED_KEEP_MS = 7 * 24 * 60 * 60_000;

export function createDelegations({ directory, onCommit = () => undefined, now = Date.now, logger = console }: {
  directory: string;
  onCommit?: () => void;
  now?: () => number;
  logger?: { warn?: (message: string) => void };
}) {
  const file = path.join(directory, 'delegations.json');
  let items: DelegationRecord[] = [];
  let team: DelegationRecord[] = [];
  const open = new Map<string, DelegationRecord>();
  const process = randomUUID();
  let commits = 0;
  let isStored = false;
  const commit = (records: DelegationRecord[]) => {
    items = records;
    isStored = true;
    commits += 1;
    team = records.filter(entry => entry.owned !== false && entry.recipient.kind === 'session');
    open.clear();
    for (const entry of records) {
      if (entry.closedAt !== null) continue;
      const key = `${entry.nodeId}:${entry.sessionId}`;
      if (!open.has(key)) open.set(key, entry);
    }
    onCommit();
  };
  const parsedRecords = (raw: readonly unknown[]) => raw.flatMap((entry) => {
    const parsed = delegationSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
  let loading: Promise<void> | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const load = () => {
    loading ??= readJson(file).then((raw) => {
      if (raw === null) return;
      const stored = fileSchema.safeParse(raw);
      if (!stored.success) {
        logger.warn?.('[nodes] the delegation registry could not be read; it starts empty');
        return;
      }
      commit(parsedRecords(stored.data.delegations));
    }, (error: Error) => {
      loading = null;
      throw error;
    });
    return loading;
  };

  const change = <Result,>(work: (current: DelegationRecord[]) => { next: DelegationRecord[]; result: Result }, { replacesUnreadable = false } = {}) => {
    const run = queue.then(async () => {
      await load().catch((error: Error) => {
        if (!replacesUnreadable) throw error;
        logger.warn?.(`[nodes] the delegation registry could not be read and is replaced: ${error.message}`);
      });
      const { next, result } = work(items);
      const kept = next.filter((entry) => entry.closedAt === null || now() - Date.parse(entry.closedAt) < CLOSED_KEEP_MS);
      await writePrivate(file, { version: 1, delegations: kept });
      commit(kept);
      return result;
    });
    queue = run.catch(() => undefined);
    return run;
  };

  const add = (delegation: Omit<DelegationRecord, 'createdAt' | 'closedAt'>) => change((current) => {
    const entry: DelegationRecord = { ...delegation, createdAt: new Date(now()).toISOString(), closedAt: null };
    return { next: [...current.filter((existing) => !(existing.nodeId === entry.nodeId && existing.sessionId === entry.sessionId)), entry], result: entry };
  });

  const close = (nodeId: string, sessionId: string) => change((current) => ({
    next: current.map((entry) => (entry.nodeId === nodeId && entry.sessionId === sessionId && entry.closedAt === null
      ? { ...entry, closedAt: new Date(now()).toISOString() }
      : entry)),
    result: undefined,
  }));

  const reopen = (nodeId: string, sessionId: string) => change((current) => ({
    next: current.map((entry) => (entry.nodeId === nodeId && entry.sessionId === sessionId ? { ...entry, closedAt: null } : entry)),
    result: undefined,
  }));

  const enableDelivery = (nodeId: string, sessionId: string) => change((current) => ({
    next: current.map((entry) => {
      if (entry.nodeId !== nodeId || entry.sessionId !== sessionId || entry.closedAt !== null) return entry;
      const { returnResult: _, ...record } = entry;
      return record;
    }),
    result: undefined,
  }));

  /**
   * Takes over the records another server kept until now. Records of its own win: it takes none once it has any file.
   * False when it has none and the other server's cannot be read (null).
   */
  const adopt = async (raw: readonly unknown[] | null) => {
    await load();
    if (isStored) return true;
    if (raw === null) return false;
    const records = parsedRecords(raw);
    if (records.length > 0) await change((current) => ({ next: isStored ? current : records, result: undefined }));
    return true;
  };

  /** Follows the server that owns the records and answers the machines whose sessions got another parent. */
  const mirror = (raw: readonly unknown[]) => change((current) => {
    const next = parsedRecords(raw);
    const parentsOf = (records: readonly DelegationRecord[]) => new Map(records.map((entry) => [`${entry.nodeId}:${entry.sessionId}`, entry.closedAt === null ? entry.parentSessionId : null]));
    const before = parentsOf(current);
    const changed = [...parentsOf(next)].filter(([key, parent]) => (before.get(key) ?? null) !== parent).map(([key]) => key.split(':', 1)[0] ?? '');
    return { next, result: [...new Set(changed)] };
  }, { replacesUnreadable: true });

  const find = (nodeId: string, sessionId: string) => open.get(`${nodeId}:${sessionId}`) ?? null;

  const findClosed = (nodeId: string, sessionId: string) => items.find((entry) => entry.nodeId === nodeId && entry.sessionId === sessionId
    && entry.closedAt !== null && now() - Date.parse(entry.closedAt) < CLOSED_KEEP_MS) ?? null;

  return {
    load,
    add,
    close,
    reopen,
    enableDelivery,
    adopt,
    mirror,
    all: (): readonly DelegationRecord[] => items,
    revision: () => `${process}:${commits}`,
    find,
    findClosed,
    team: () => team,
    nodeOf: (sessionId: string) => items.findLast((entry) => entry.sessionId === sessionId)?.nodeId ?? null,
    openFor: (nodeId: string) => items.filter((entry) => entry.nodeId === nodeId && entry.closedAt === null && entry.returnResult !== false),
    ownedBy: (parentSessionId: string) => items.filter((entry) => entry.closedAt === null && entry.owned !== false && entry.recipient.kind === 'session' && entry.parentSessionId === parentSessionId),
  };
}

export type Delegations = ReturnType<typeof createDelegations>;
