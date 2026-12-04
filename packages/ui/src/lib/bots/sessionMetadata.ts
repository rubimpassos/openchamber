import { z } from 'zod';
import type { Session } from '@/lib/opencode/model';
import { parseMetadata } from '@/lib/metadataParse';
import { operatorChildParentId } from '@/lib/sessionOperatorChild';

const scope = { source: z.literal('bot'), projectId: z.string().min(1), botId: z.string().min(1), itemId: z.string().min(1) };
const automationSchema = z.object({ openchamber: z.object({ automation: z.union([
  z.object({ ...scope, stage: z.enum(['investigation', 'fixing', 'judge']) }),
  z.object({ ...scope, role: z.literal('conversation') }),
]) }) });

const mainSchema = z.object({ openchamber: z.object({ automation: z.object({ source: z.literal('bot'), role: z.literal('main'), botId: z.string().min(1) }) }) });
const workSchema = z.object({ openchamber: z.object({ automation: z.object({
  source: z.literal('bot'), role: z.literal('work'), botId: z.string().min(1),
  projectId: z.string().min(1), mainSessionId: z.string().min(1),
}) }) });

export const botAutomation = (session: Session | undefined) => automationSchema.safeParse(session?.metadata).data?.openchamber.automation ?? null;
export const botMainAutomation = (session: Session | undefined) => mainSchema.safeParse(session?.metadata).data?.openchamber.automation ?? null;
export const botWorkAutomation = (session: Session | undefined) => parseMetadata(workSchema, session?.metadata).data?.openchamber.automation ?? null;
export const botSessionParentId = (session: Session) => session.parentID ?? operatorChildParentId(session.metadata);

export function isBotWorkerSession(session: Session | null | undefined): boolean {
  const automation = botAutomation(session ?? undefined);
  return automation !== null && 'stage' in automation;
}

/** Metadata owns membership. Child sessions inherit visibility even without their own marker. */
export function botSessionIds(sessions: readonly Session[]): ReadonlySet<string> {
  const children = new Map<string, string[]>();
  const ids = new Set<string>();
  for (const session of sessions) {
    if (botAutomation(session) || botMainAutomation(session) || botWorkAutomation(session)) ids.add(session.id);
    const parentId = botSessionParentId(session);
    if (parentId) {
      const siblings = children.get(parentId) ?? [];
      siblings.push(session.id);
      children.set(parentId, siblings);
    }
  }
  const queue = [...ids];
  for (let index = 0; index < queue.length; index += 1) {
    for (const id of children.get(queue[index]) ?? []) {
      if (ids.has(id)) continue;
      ids.add(id);
      queue.push(id);
    }
  }
  return ids;
}

export function botSessionOwner(sessionId: string, sessions: ReadonlyMap<string, Session>) {
  const visited = new Set<string>();
  let session = sessions.get(sessionId);
  while (session && !visited.has(session.id)) {
    visited.add(session.id);
    const owner = botAutomation(session) ?? botWorkAutomation(session) ?? botMainAutomation(session);
    if (owner) return owner;
    const parentId = botSessionParentId(session);
    session = parentId ? sessions.get(parentId) : undefined;
  }
  return null;
}
