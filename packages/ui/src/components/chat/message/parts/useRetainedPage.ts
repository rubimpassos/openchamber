import React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { useChatTranscriptDirectory } from '@/components/chat/chatColumnSession';
import { useBotArtifactRead } from '@/hooks/useBotArtifactRead';
import { useSpaceArchiveLookup } from '@/hooks/useSpaceArchiveLookup';
import type { BotArtifactFailure, BotArtifactRead, NativeBotArtifactRead } from '@/lib/bots/artifacts';
import { botAutomation, botWorkAutomation } from '@/lib/bots/sessionMetadata';
import { isVSCodeRuntime } from '@/lib/desktop';
import type { Session, ToolPart } from '@/lib/opencode/model';
import { normalizePath } from '@/lib/pathNormalization';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useSession } from '@/sync/sync-context';
import { nativePageReference, retainedPageReference, type NativePageReference } from './retainedPage';
import { useToolContentCompletion } from './useToolContentCompletion';

type RetainedPage =
    | { readonly kind: 'live' }
    | { readonly kind: 'pending' }
    | { readonly kind: 'failed'; readonly cause: BotArtifactFailure; readonly retry: (() => void) | null }
    | { readonly kind: 'ready'; readonly data: BotArtifactRead | NativeBotArtifactRead };

type SessionOwner =
    | { readonly kind: 'unknown' }
    | { readonly kind: 'ordinary'; readonly archivedIn: string | null }
    | { readonly kind: 'bot'; readonly projectId: string; readonly itemId: string }
    | { readonly kind: 'work' };

const LIVE: RetainedPage = { kind: 'live' };
const PENDING: RetainedPage = { kind: 'pending' };
const NOT_RETAINED: RetainedPage = { kind: 'failed', cause: 'failed', retry: null };
const UNKNOWN: SessionOwner = { kind: 'unknown' };
const ORDINARY: SessionOwner = { kind: 'ordinary', archivedIn: null };
const WORK: SessionOwner = { kind: 'work' };
const NOT_NAMED: NativePageReference = { kind: 'none' };

function unreachable(value: never): never {
    throw new TypeError(`Unknown retained page state: ${JSON.stringify(value)}`);
}

function classifySession(session: Session | undefined): SessionOwner {
    if (!session) return UNKNOWN;
    const ordinary: SessionOwner = {
        kind: 'ordinary', archivedIn: session.time.archived === undefined ? null : normalizePath(session.directory),
    };
    if (!session.metadata?.openchamber) return ordinary;
    const found = botAutomation(session);
    if (found) return { kind: 'bot', projectId: found.projectId, itemId: found.itemId };
    return botWorkAutomation(session) ? WORK : ordinary;
}

function useSessionOwner(sessionId: string, directory: string | undefined): SessionOwner {
    const scoped = useSession(sessionId, directory);
    const global = useGlobalSessionsStore(useShallow((state): SessionOwner => {
        if (isVSCodeRuntime()) return ORDINARY;
        return classifySession(state.entityById.get(sessionId));
    }));
    if (isVSCodeRuntime()) return ORDINARY;
    const local = classifySession(scoped);
    switch (local.kind) {
        case 'bot':
        case 'work':
            return local;
        case 'ordinary': return global.kind === 'bot' || global.kind === 'work' ? global : local;
        case 'unknown': return global;
        default: return unreachable(local);
    }
}

export function useRetainedPage(part: ToolPart, drawn: boolean, declared: boolean): RetainedPage {
    const { sessionID, messageID, callID, state } = part;
    const storeDirectory = useChatTranscriptDirectory();
    const owner = useSessionOwner(sessionID, storeDirectory ?? undefined);
    const archive = useSpaceArchiveLookup(
        drawn && declared && owner.kind === 'ordinary' && !isVSCodeRuntime() ? owner.archivedIn : null,
    );
    const retaining = !drawn ? 'ordinary' : archive.kind === 'archived' ? 'archive' : owner.kind;
    const reference = React.useMemo(
        () => (retaining === 'bot' || retaining === 'archive' ? retainedPageReference(state) : null),
        [retaining, state],
    );
    const native = React.useMemo(
        () => (retaining === 'work' || retaining === 'archive' ? nativePageReference({ sessionID, messageID, callID, state }) : NOT_NAMED),
        [retaining, sessionID, messageID, callID, state],
    );
    const named = reference !== null || native.kind !== 'none';
    const needsResult = retaining !== 'ordinary' && retaining !== 'unknown' && !named && state.status === 'completed';
    const completion = useToolContentCompletion(
        part, needsResult, storeDirectory ?? undefined, archive.kind === 'archived' ? archive.address : null,
    );
    const read = useBotArtifactRead(
        owner.kind === 'bot' && reference
            ? { projectId: owner.projectId, itemId: owner.itemId, artifactId: reference.id, call: { sessionId: sessionID, callId: callID } }
            : native.kind === 'named'
                ? { workSessionId: sessionID, artifactId: native.artifactId, call: { sessionId: sessionID, messageId: messageID, callId: callID } }
                : null,
    );
    if (!drawn) return LIVE;
    switch (archive.kind) {
        case 'unknown': return PENDING;
        case 'unreadable': return { kind: 'failed', cause: 'failed', retry: archive.retry };
        case 'outside':
        case 'archived':
            break;
        default: return unreachable(archive);
    }
    switch (retaining) {
        case 'ordinary': return LIVE;
        case 'unknown': return PENDING;
        case 'bot':
        case 'work':
        case 'archive':
            break;
        default: return unreachable(retaining);
    }
    if (retaining === 'archive' && reference !== null) return LIVE;
    if (native.kind === 'unverified') return NOT_RETAINED;
    if (read) {
        switch (read.kind) {
            case 'loading': return PENDING;
            case 'failed': return { kind: 'failed', cause: read.cause, retry: read.retry };
            case 'ready': return { kind: 'ready', data: read.data };
            default: return unreachable(read);
        }
    }
    const unnamed = retaining === 'bot' ? NOT_RETAINED : LIVE;
    switch (state.status) {
        case 'pending':
        case 'running':
            return retaining === 'bot' ? PENDING : LIVE;
        case 'error':
            return unnamed;
        case 'completed':
            switch (completion.status) {
                case 'loading': return PENDING;
                case 'failed': return { kind: 'failed', cause: 'failed', retry: completion.retry };
                case 'whole': return unnamed;
                default: return unreachable(completion);
            }
        default:
            return unreachable(state);
    }
}
