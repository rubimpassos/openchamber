import { z } from 'zod';
import { isSquadSession, sessionOwnerId } from '../session-lineage.js';
import type { JsonObject, JsonValue } from '../shared/json-values.js';
import { isString } from './inputs.js';
import { keepNewest } from './push-tags.js';

const SESSION_FACT_TTL_MS = 60 * 1000;
const SQUAD_SESSION_LIMIT = 5000;

type AutomationNotificationPolicy = 'attention' | 'finish';

interface SessionEvent {
  type?: unknown;
  properties?: {
    metadata?: JsonValue | undefined;
    info?: { parentID?: JsonValue | undefined; metadata?: JsonValue | undefined } | undefined;
  } | undefined;
}

const attentionOnlySchema = z.object({ openchamber: z.object({ automation: z.object({ notify: z.literal('attention') }) }) });

export const automationNotificationPolicyOf = (metadata: unknown): AutomationNotificationPolicy =>
  attentionOnlySchema.safeParse(metadata).success ? 'attention' : 'finish';

type SessionRecordRead = (sessionId: string, directory: string | undefined, spaceId: string | null) => Promise<JsonObject | null>;

export const createSessionParents = (readRecord: SessionRecordRead) => {
  const parents = new Map<string, { parentID: string | null; at: number }>();
  const policies = new Map<string, { policy: AutomationNotificationPolicy; at: number }>();
  const squadSessions = new Map<string, true>();
  const sessionFactKey = (sessionId: string, directory: string | undefined, spaceId: string | null) => `${spaceId || ''}\0${directory || ''}\0${sessionId}`;
  const squadKey = (sessionId: string, spaceId: string | null) => `${spaceId || ''}\0${sessionId}`;

  const rememberSquad = (sessionId: string, spaceId: string | null, record: { metadata?: unknown } | undefined) => {
    if (!isSquadSession(record)) return;
    squadSessions.set(squadKey(sessionId, spaceId), true);
    keepNewest(squadSessions, SQUAD_SESSION_LIMIT);
  };

  const parentIdFromEvent = (event: SessionEvent) => {
    if (event.type !== 'session.created' && event.type !== 'session.updated') return undefined;
    const info = event.properties?.info;
    if (isString(info?.parentID) && info.parentID.length > 0) return info.parentID;
    return event.type === 'session.created' ? sessionOwnerId({ metadata: info?.metadata }) : undefined;
  };

  const metadataFromEvent = (event: SessionEvent) => {
    if (event.type === 'session.metadata.updated') return event.properties;
    return event.type === 'session.created' || event.type === 'session.updated' ? event.properties?.info : undefined;
  };

  const rememberPolicy = (key: string, metadata: unknown) => {
    const policy = automationNotificationPolicyOf(metadata);
    policies.set(key, { policy, at: Date.now() });
    return policy;
  };

  const observe = (event: SessionEvent, sessionId: string, directory: string | undefined, spaceId: string | null) => {
    if (event.type === 'session.created') rememberSquad(sessionId, spaceId, event.properties?.info);
    const parentID = parentIdFromEvent(event);
    const key = sessionFactKey(sessionId, directory, spaceId);
    if (parentID !== undefined) parents.set(key, { parentID, at: Date.now() });
    const carrier = metadataFromEvent(event);
    if (carrier && Object.hasOwn(carrier, 'metadata')) rememberPolicy(key, carrier.metadata);
  };

  const readFacts = async (key: string, sessionId: string, directory: string | undefined, spaceId: string | null) => {
    const record = await readRecord(sessionId, directory, spaceId);
    if (!record) return undefined;
    const parentID = sessionOwnerId(record);
    rememberSquad(sessionId, spaceId, record);
    parents.set(key, { parentID, at: Date.now() });
    return { parentID, policy: rememberPolicy(key, record.metadata) };
  };

  const policyOf = async (sessionId: string, directory: string | undefined, spaceId: string | null) => {
    const key = sessionFactKey(sessionId, directory, spaceId);
    const cached = policies.get(key);
    if (cached && Date.now() - cached.at <= SESSION_FACT_TTL_MS) return cached.policy;
    policies.delete(key);
    return (await readFacts(key, sessionId, directory, spaceId))?.policy;
  };

  const parentIdOf = async (sessionId: string, directory: string | undefined, spaceId: string | null) => {
    if (!sessionId) return undefined;
    const key = sessionFactKey(sessionId, directory, spaceId);
    const cached = parents.get(key);
    if (cached && Date.now() - cached.at <= SESSION_FACT_TTL_MS) return cached.parentID;
    parents.delete(key);
    return (await readFacts(key, sessionId, directory, spaceId))?.parentID;
  };

  const isSquadWorker = async (sessionId: string, directory: string | undefined, spaceId: string | null) => {
    const key = squadKey(sessionId, spaceId);
    if (squadSessions.has(key)) return true;
    await parentIdOf(sessionId, directory, spaceId);
    return squadSessions.has(key);
  };

  return { observe, parentIdFromEvent, parentIdOf, policyOf, isSquadWorker };
};
