import React from 'react';
import { z } from 'zod';
import {
  fetchLimitAccounts,
  fetchPreferredAccount,
  setPreferredAccount,
  type LimitAccount,
} from '@/lib/limit-failover/client';
import { subscribeOpenchamberEvents } from '@/lib/openchamberEvents';
import { subscribeCredentialChanges } from '@/lib/opencode/integration-catalog';
import { nodeIdOfLocation } from '@/lib/locations/location';
import { loadDesktopSettings, updateDesktopSettings } from '@/lib/persistence';
import { runtimeFetch } from '@/lib/runtime-fetch';

/**
 * What the provider does when its active account hits its usage limit, the
 * provider-wide counterpart of a session's account choice:
 *
 * - automatic: the next account becomes active for every session following
 *   the global settings (`accountSwitchProviders`).
 * - preferred: the same, and the preferred account comes back once its limit
 *   lifts (`accountSwitchProviders` plus the server's preferred account).
 * - fixed: the active account stays; a limit ends the turn unless a fallback
 *   model is set.
 */
export type ProviderAccountMode = 'automatic' | 'preferred' | 'fixed';

export interface ProviderAccountModeState {
  /** Null until both stored halves were read. */
  mode: ProviderAccountMode | null;
  preferredId: string | null;
  /** `credentialId` names the preferred account for `preferred`; ignored otherwise. */
  setMode: (mode: ProviderAccountMode, credentialId: string | null) => Promise<void>;
}

const withProvider = (list: string[], providerId: string, included: boolean) => (included
  ? Array.from(new Set([...list, providerId]))
  : list.filter((id) => id !== providerId));

const switchAnswer = z.object({ enabled: z.boolean() });

/**
 * Whether the provider switches accounts on a limit. This computer keeps it in
 * its own settings; a paired machine's settings are reached through the
 * machine's provider-account-switch route, since the hub never forwards its
 * settings file.
 */
const readSwitching = async (providerId: string, directory: string | null): Promise<boolean> => {
  if (!nodeIdOfLocation(directory)) return ((await loadDesktopSettings())?.accountSwitchProviders ?? []).includes(providerId);
  const response = await runtimeFetch(`/api/config/provider-account-switch/${encodeURIComponent(providerId)}`, { directory });
  if (!response.ok) throw new Error(`Account switching could not be read (${response.status})`);
  return switchAnswer.parse(await response.json()).enabled;
};

const writeSwitching = async (providerId: string, directory: string | null, enabled: boolean): Promise<void> => {
  if (!nodeIdOfLocation(directory)) {
    // The list is shared by every provider page and every window, so the
    // write starts from the stored list, not the one read when this page opened.
    const stored = (await loadDesktopSettings())?.accountSwitchProviders ?? [];
    const result = await updateDesktopSettings({ accountSwitchProviders: withProvider(stored, providerId, enabled) });
    if (!result.ok) throw new Error('Settings were not saved');
    return;
  }
  const response = await runtimeFetch(`/api/config/provider-account-switch/${encodeURIComponent(providerId)}`, {
    directory, method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
  });
  if (!response.ok) throw new Error(`Account switching was not saved (${response.status})`);
};

export const useProviderAccountMode = (providerId: string, directory: string | null, enabled: boolean): ProviderAccountModeState => {
  const [switching, setSwitching] = React.useState<boolean | null>(null);
  const [preferredId, setPreferredId] = React.useState<string | null>(null);

  React.useEffect(() => {
    setSwitching(null);
    setPreferredId(null);
    if (!enabled) return undefined;
    let cancelled = false;
    void Promise.all([
      readSwitching(providerId, directory),
      fetchPreferredAccount(providerId, directory).catch(() => null),
    ]).then(([nextSwitching, nextPreferred]) => {
      if (cancelled) return;
      setSwitching(nextSwitching);
      setPreferredId(nextPreferred);
    }).catch(() => {
      // An unread setting is not "fixed": the field stays hidden until a read succeeds.
      if (!cancelled) setSwitching(null);
    });
    return () => {
      cancelled = true;
    };
  }, [directory, enabled, providerId]);

  const setMode = React.useCallback(async (mode: ProviderAccountMode, credentialId: string | null) => {
    const previous = { switching, preferredId };
    const nextSwitching = mode !== 'fixed';
    const nextPreferred = mode === 'preferred' ? credentialId : null;
    setSwitching(nextSwitching);
    setPreferredId(nextPreferred);
    try {
      // The preferred account goes first: a machine without the failover routes
      // refuses it before its switching setting changes.
      await setPreferredAccount(providerId, nextPreferred, directory);
      await writeSwitching(providerId, directory, nextSwitching);
    } catch {
      setSwitching(previous.switching);
      setPreferredId(previous.preferredId);
    }
  }, [directory, preferredId, providerId, switching]);

  const mode: ProviderAccountMode | null = switching === null
    ? null
    : !switching ? 'fixed' : preferredId ? 'preferred' : 'automatic';
  return { mode, preferredId, setMode };
};

/** Each stored account's swept usage and live limit marks, by credential id. */
export const useAccountLimits = (providerId: string, directory: string | null, enabled: boolean): ReadonlyMap<string, LimitAccount> => {
  const [read, setRead] = React.useState<{ providerId: string; directory: string | null; accounts: LimitAccount[] } | null>(null);
  const [revision, setRevision] = React.useState(0);

  React.useEffect(() => {
    if (!enabled) return undefined;
    const reload = () => setRevision((value) => value + 1);
    const unsubscribeCredentials = subscribeCredentialChanges(reload, null);
    const unsubscribeEvents = subscribeOpenchamberEvents((event) => {
      if (event.type === 'limit-failover') reload();
    });
    return () => {
      unsubscribeCredentials();
      unsubscribeEvents();
    };
  }, [enabled]);


  React.useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    void fetchLimitAccounts(providerId, directory)
      .then((next) => {
        if (active) setRead({ providerId, directory, accounts: next });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [directory, enabled, providerId, revision]);

  const accounts = enabled && read?.providerId === providerId && read.directory === directory ? read.accounts : null;
  return React.useMemo(() => new Map((accounts ?? []).map((account) => [account.id, account])), [accounts]);
};

