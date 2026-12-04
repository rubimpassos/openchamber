import React from 'react';

import {
    botArtifactFailure, fetchBotArtifact, fetchNativeBotArtifact,
    type BotArtifactFailure, type BotArtifactRead, type NativeBotArtifactRead,
} from '@/lib/bots/artifacts';
import { BotsApiError } from '@/lib/botsApi';
import { useBotsRuntime } from '@/lib/botsRuntime';

type BotArtifactCall = { readonly sessionId: string; readonly callId: string; readonly messageId?: string };
type BotArtifactTarget = {
    readonly projectId: string;
    readonly itemId: string;
    readonly artifactId: string;
    readonly call?: Pick<BotArtifactCall, 'sessionId' | 'callId'>;
};
type NativeBotArtifactTarget = {
    readonly workSessionId: string;
    readonly artifactId: string;
    readonly call: Required<BotArtifactCall>;
};
type RetainedRead = BotArtifactRead | NativeBotArtifactRead;
type ReadState<Data> =
    | { readonly kind: 'loading' }
    | { readonly kind: 'failed'; readonly cause: BotArtifactFailure; readonly retry: () => void }
    | { readonly kind: 'ready'; readonly data: Data };

type PagePayload = Extract<BotArtifactRead['payload'], { version: 1 }>;
type Snapshot =
    | { readonly artifact: BotArtifactRead['artifact']; readonly payload: PagePayload }
    | NativeBotArtifactRead;
type Held = { readonly request: string } & (
    | { readonly data: RetainedRead }
    | { readonly data: null; readonly cause: BotArtifactFailure }
);

const MAX_REMEMBERED_CHARACTERS = 64 * 1024 * 1024;
const remembered = new Map<string, { readonly snapshot: Snapshot; readonly characters: number }>();
let rememberedCharacters = 0;
let rememberedGeneration = -1;

const isNativeRead = (read: RetainedRead): read is NativeBotArtifactRead => !('producer' in read.artifact.source);

function snapshotOf(read: RetainedRead): Snapshot | null {
    if (isNativeRead(read)) return read;
    return read.payload.version === 1 ? { artifact: read.artifact, payload: read.payload } : null;
}

function remember(generation: number, key: string, read: RetainedRead): void {
    const snapshot = snapshotOf(read);
    if (!snapshot) return;
    const { payload } = snapshot;
    if (generation !== rememberedGeneration) {
        remembered.clear();
        rememberedCharacters = 0;
        rememberedGeneration = generation;
    }
    const characters = payload.assets.reduce(
        (total, asset) => total + (asset.status === 'ready' ? asset.data.length : 0),
        payload.body.content.length,
    );
    rememberedCharacters += characters - (remembered.get(key)?.characters ?? 0);
    remembered.delete(key);
    remembered.set(key, { snapshot, characters });
    for (const [oldest, entry] of remembered) {
        if (rememberedCharacters <= MAX_REMEMBERED_CHARACTERS || oldest === key) break;
        remembered.delete(oldest);
        rememberedCharacters -= entry.characters;
    }
}

const isSnapshotOf = ({ artifact: { id, source } }: Pick<RetainedRead, 'artifact'>, artifactId: string, call: BotArtifactCall | null): boolean => (
    id === artifactId
    && (call === null || (source.sessionId === call.sessionId && source.callId === call.callId
        && (call.messageId === undefined || source.messageId === call.messageId)))
);

export function useBotArtifactRead(target: BotArtifactTarget, fresh?: boolean): ReadState<BotArtifactRead>;
export function useBotArtifactRead(target: BotArtifactTarget | null, fresh?: boolean): ReadState<BotArtifactRead> | null;
export function useBotArtifactRead(target: BotArtifactTarget | NativeBotArtifactTarget | null, fresh?: boolean): ReadState<RetainedRead> | null;
export function useBotArtifactRead(target: BotArtifactTarget | NativeBotArtifactTarget | null, fresh = false): ReadState<RetainedRead> | null {
    const runtime = useBotsRuntime();
    const [attempt, retry] = React.useReducer((count: number) => count + 1, 0);
    const [held, setHeld] = React.useState<Held | null>(null);
    const item = target && 'projectId' in target ? target : null;
    const work = target && 'workSessionId' in target ? target : null;
    const projectId = item?.projectId;
    const itemId = item?.itemId;
    const workSessionId = work?.workSessionId;
    const artifactId = target?.artifactId;
    const sessionId = target?.call?.sessionId;
    const callId = target?.call?.callId;
    const messageId = work?.call.messageId;
    const call = React.useMemo<BotArtifactCall | null>(
        () => {
            if (!sessionId || !callId) return null;
            return messageId ? { sessionId, callId, messageId } : { sessionId, callId };
        },
        [sessionId, callId, messageId],
    );
    const key = target ? JSON.stringify([runtime.generation, workSessionId, projectId, itemId, artifactId]) : null;
    const request = key === null ? null : JSON.stringify([key, sessionId, callId, messageId, attempt]);
    let current: Held | null = held !== null && held.request === request ? held : null;
    if (request !== null && key !== null && artifactId && current === null && !fresh) {
        const snapshot = remembered.get(key)?.snapshot;
        if (snapshot && isSnapshotOf(snapshot, artifactId, call)) {
            current = { request, data: snapshot };
            setHeld(current);
        }
    }
    const pending = request !== null && current === null;
    React.useEffect(() => {
        if (!pending || request === null || key === null || !artifactId) return;
        const read = workSessionId
            ? (signal: AbortSignal): Promise<RetainedRead> => fetchNativeBotArtifact(workSessionId, artifactId, signal)
            : projectId && itemId
                ? (signal: AbortSignal): Promise<RetainedRead> => fetchBotArtifact({ projectId, itemId }, artifactId, signal)
                : null;
        if (!read) return;
        const controller = new AbortController();
        const settle = (next: Held) => {
            if (controller.signal.aborted || runtime.signal.aborted) return;
            if (next.data) remember(runtime.generation, key, next.data);
            setHeld(next);
        };
        void (async () => {
            try {
                const data = await read(controller.signal);
                settle(isSnapshotOf(data, artifactId, call) ? { request, data } : { request, data: null, cause: 'failed' });
            } catch (error) {
                settle({ request, data: null, cause: error instanceof BotsApiError ? botArtifactFailure(error) : 'failed' });
            }
        })();
        return () => controller.abort();
    }, [pending, request, key, projectId, itemId, workSessionId, artifactId, call, runtime]);
    if (request === null) return null;
    if (current === null) return { kind: 'loading' };
    return current.data ? { kind: 'ready', data: current.data } : { kind: 'failed', cause: current.cause, retry };
}
