import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { botSessionOwner } from '@/lib/bots/sessionMetadata';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';

/** Content search can return bot sessions the ordinary collection left out. */
export function useExcludeBotSearchResults<T extends { sessionId: string }>(search: {
  results: readonly T[];
  totalCount: number | null;
}, unnestedResults: readonly T[], active: boolean) {
  const botSessionIds = useGlobalSessionsStore(useShallow((state) => active
    ? search.results.filter((result) => botSessionOwner(result.sessionId, state.entityById)).map((result) => result.sessionId)
    : []));
  const results = React.useMemo(() => {
    if (botSessionIds.length === 0) return unnestedResults;
    const botIds = new Set(botSessionIds);
    return unnestedResults.filter((result) => !botIds.has(result.sessionId));
  }, [botSessionIds, unnestedResults]);
  // Indexed totals include bot matches on pages that have not loaded yet.
  return { results, totalCount: botSessionIds.length > 0 ? null : search.totalCount };
}
