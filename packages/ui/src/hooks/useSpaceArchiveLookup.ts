import React from 'react';

import { refreshSpaceArchives, useSpaceArchivesStore, type SpaceArchiveAddress } from '@/lib/spaces/space-archives';

type ArchiveLookup =
    | { readonly kind: 'outside' }
    | { readonly kind: 'archived'; readonly address: SpaceArchiveAddress }
    | { readonly kind: 'unknown' }
    | { readonly kind: 'unreadable'; readonly retry: () => void };

const OUTSIDE: ArchiveLookup = { kind: 'outside' };
const LOOKING: ArchiveLookup = { kind: 'unknown' };

export function useSpaceArchiveLookup(directory: string | null): ArchiveLookup {
    const [attempt, retry] = React.useReducer((count: number) => count + 1, 0);
    const [unreadAttempt, setUnreadAttempt] = React.useState<number | null>(null);
    const [reread, setReread] = React.useState(false);
    const found = useSpaceArchivesStore((state) => {
        if (directory === null) return 'outside';
        const archive = state.byDirectory?.get(directory);
        if (archive) return archive;
        return state.byDirectory === null || !reread ? 'unknown' : 'outside';
    });
    React.useEffect(() => {
        if (found !== 'unknown') return;
        let active = true;
        refreshSpaceArchives().then(
            () => {
                if (!active) return;
                if (useSpaceArchivesStore.getState().byDirectory === null) retry();
                else setReread(true);
            },
            () => { if (active) setUnreadAttempt(attempt); },
        );
        return () => { active = false; };
    }, [found, attempt]);
    if (found === 'outside') return OUTSIDE;
    if (found === 'unknown') return unreadAttempt === attempt ? { kind: 'unreadable', retry } : LOOKING;
    return { kind: 'archived', address: { kind: 'space-archive', directory: found.directory } };
}
