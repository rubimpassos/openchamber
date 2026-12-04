import { getRuntimeKey } from '@/lib/runtime-switch';
import { spaceIdOfDirectory } from '@/lib/spaces/space-route';

export const CONVERSATION_QUEUE_OWNER = 'bot-conversation';
export const WORK_QUEUE_OWNER = 'bot-work';
export const workQueueOwner = (spaceId: string): string => `${WORK_QUEUE_OWNER}:${spaceId}`;

type QueueIdentity = { readonly runtimeKey: string; readonly directory: string; readonly sessionId: string };
type QueueSessions = { readonly sessions: readonly { readonly sessionId: string }[] };
type WorkSnapshot = { readonly sessions: readonly { readonly queueOwner?: string; readonly directory: string }[] };

export const ownerSnapshotDirectory = (owner: string): string | null => (
    owner && owner !== CONVERSATION_QUEUE_OWNER ? `/spaces/${owner.replace(/^bot-work:/, '')}` : null
);

export const isWorkSnapshotForSpace = (snapshot: WorkSnapshot, owner: string): boolean => {
    const spaceId = spaceIdOfDirectory(ownerSnapshotDirectory(owner));
    return spaceId !== null && snapshot.sessions.every((session) => session.queueOwner === WORK_QUEUE_OWNER
        && spaceIdOfDirectory(session.directory) === spaceId);
};

export const snapshotOwning = <Snapshot extends QueueSessions>(
    snapshot: Snapshot & { readonly conversation?: Snapshot },
    owner: string,
    sessionId: string,
): Snapshot => {
    const { conversation } = snapshot;
    if (!conversation) return snapshot;
    const isConversationSession = owner === CONVERSATION_QUEUE_OWNER
        || conversation.sessions.some((entry) => entry.sessionId === sessionId);
    return isConversationSession ? conversation : snapshot;
};

export function createMessageQueueOwners(identityOfKey: (key: string) => QueueIdentity | null) {
    const appliedRevisions = new Map<string, number>();
    const snapshotRevisions = new Map<string, number>();
    const conversationSessions = new Set<string>();
    const workSessions = new Set<string>();
    const scoped = (runtimeKey: string, name: string): string => `${runtimeKey}\n${name}`;

    const ownerOf = (directory: string, sessionId?: string, runtimeKey = getRuntimeKey()): string => (
        sessionId && workSessions.has(scoped(runtimeKey, `${spaceIdOfDirectory(directory)}\n${sessionId}`))
            ? workQueueOwner(spaceIdOfDirectory(directory) ?? '')
            : sessionId && conversationSessions.has(scoped(runtimeKey, sessionId))
            ? CONVERSATION_QUEUE_OWNER
            : spaceIdOfDirectory(directory) ?? ''
    );

    const adoptWorkSession = (identity: QueueIdentity): void => {
        const spaceId = spaceIdOfDirectory(identity.directory);
        const session = scoped(identity.runtimeKey, `${spaceId}\n${identity.sessionId}`);
        if (workSessions.has(session)) return;
        workSessions.add(session);
        for (const key of appliedRevisions.keys()) {
            const current = identityOfKey(key);
            if (current?.runtimeKey === identity.runtimeKey && spaceIdOfDirectory(current.directory) === spaceId
                && current.sessionId === identity.sessionId) appliedRevisions.delete(key);
        }
    };

    const adoptConversationSession = (runtimeKey: string, sessionId: string): void => {
        const session = scoped(runtimeKey, sessionId);
        if (conversationSessions.has(session)) return;
        conversationSessions.add(session);
        for (const key of appliedRevisions.keys()) {
            const identity = identityOfKey(key);
            if (identity?.runtimeKey === runtimeKey && identity.sessionId === sessionId) appliedRevisions.delete(key);
        }
    };

    const newestSessionRevision = (runtimeKey: string, owner: string, sessionId: string): number => {
        let newest = -1;
        for (const [key, revision] of appliedRevisions) {
            if (revision <= newest) continue;
            const identity = identityOfKey(key);
            if (identity?.runtimeKey === runtimeKey && identity.sessionId === sessionId
                && ownerOf(identity.directory, identity.sessionId, runtimeKey) === owner) {
                newest = revision;
            }
        }
        return newest;
    };

    const snapshotRevision = (runtimeKey: string, owner: string): number => (
        snapshotRevisions.get(scoped(runtimeKey, owner)) ?? -1
    );

    const recordSnapshotRevision = (runtimeKey: string, owner: string, revision: number): void => {
        snapshotRevisions.set(scoped(runtimeKey, owner), revision);
    };

    const forgetRuntime = (runtimeKey: string): void => {
        const prefix = scoped(runtimeKey, '');
        for (const key of snapshotRevisions.keys()) {
            if (key.startsWith(prefix)) snapshotRevisions.delete(key);
        }
        for (const key of appliedRevisions.keys()) {
            if (identityOfKey(key)?.runtimeKey === runtimeKey) appliedRevisions.delete(key);
        }
        for (const session of conversationSessions) {
            if (session.startsWith(prefix)) conversationSessions.delete(session);
        }
        for (const session of workSessions) {
            if (session.startsWith(prefix)) workSessions.delete(session);
        }
    };

    return {
        appliedRevisions, ownerOf, adoptConversationSession, adoptWorkSession, newestSessionRevision,
        snapshotRevision, recordSnapshotRevision, forgetRuntime,
    };
}
