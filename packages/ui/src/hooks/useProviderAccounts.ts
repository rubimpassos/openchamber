import React from 'react';
import { findIntegrationForProvider, getCredentialConnections } from '@/components/sections/providers/providerAuth';
import { fetchLimitAccounts, type LimitAccount } from '@/lib/limit-failover/client';
import { loadIntegrationCatalog, peekIntegrationCatalog, subscribeCredentialChanges } from '@/lib/opencode/integration-catalog';
import { subscribeOpenchamberEvents } from '@/lib/openchamberEvents';
import { upstreamKeyOf } from '@/lib/locations/location';

type Account = { id: string; label: string; limits: LimitAccount | null };

const NO_SIGN_INS: { id: string; label: string }[] = [];
const NO_LIMITS: LimitAccount[] = [];

/** The provider's stored accounts from OpenCode, with the usage the failover swept for them. */
// A session account swaps the request's sign-in token, so only sign-ins count.
const signInAccounts = (integrations: Parameters<typeof findIntegrationForProvider>[0], providerId: string) => (
  getCredentialConnections(findIntegrationForProvider(integrations, providerId)).filter((credential) => credential.method === 'oauth')
);

const loadSignInAccounts = async (providerId: string, directory: string | null) => signInAccounts((await loadIntegrationCatalog(directory)).integrations, providerId);

export const useProviderAccounts = (
  providerId: string,
  enabled: boolean,
  sessionId: string | null,
  // The session's directory: a paired machine's session runs on that machine's accounts.
  directory: string | null,
  loadAccounts: (providerId: string, directory: string | null) => Promise<{ id: string; label: string }[]> = loadSignInAccounts,
): Account[] => {
  // Each read names the machine it came from, so a session on another machine
  // never shows, or pins, the accounts of the one read before.
  const machine = upstreamKeyOf(directory);
  const [read, setCredentials] = React.useState<{ machine: string; list: { id: string; label: string }[] }>(() => ({
    machine, list: signInAccounts(peekIntegrationCatalog(directory)?.integrations ?? [], providerId),
  }));
  const [limitRead, setLimits] = React.useState<{ machine: string; list: LimitAccount[] } | null>(null);
  const credentials = read.machine === machine ? read.list : NO_SIGN_INS;
  const limits = limitRead?.machine === machine ? limitRead.list : NO_LIMITS;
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
    void loadAccounts(providerId, directory)
      .then((next) => {
        if (active) setCredentials({ machine: upstreamKeyOf(directory), list: next });
      })
      .catch(() => undefined);
    // Usage only decorates the list: an unreachable sweep leaves the accounts listed.
    void fetchLimitAccounts(providerId, directory)
      .then((next) => {
        if (active) setLimits({ machine: upstreamKeyOf(directory), list: next });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [directory, enabled, providerId, sessionId, revision, loadAccounts]);

  return React.useMemo(() => credentials.map((credential) => ({
    id: credential.id,
    label: credential.label,
    limits: limits.find((entry) => entry.id === credential.id) ?? null,
  })), [credentials, limits]);
};
