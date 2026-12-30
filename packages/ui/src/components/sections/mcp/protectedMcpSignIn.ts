import React from 'react';
import { useI18n } from '@/lib/i18n';
import { useMcpStore } from '@/stores/useMcpStore';
import { loopbackCallbackMode, reachesServerOnThisMachine } from '@/components/sections/providers/provider-oauth';
import { startProtectedAwsSso, startProtectedOAuth, ProtectedMcpRequestError, type ProtectedConnectionView } from './protectedMcp';
import { ERROR_KEYS, type ProtectedSignInFlow } from './protectedMcpPageTypes';

export type WaitingSignIn = Extract<ProtectedSignInFlow, { attempt: string }>;
export type StartedSignIn = Omit<WaitingSignIn, 'kind' | 'needsAddress'>;

const OAUTH_ATTEMPT_MS = 600_000;

export const usesAwsSso = (view: ProtectedConnectionView): boolean =>
  view.editable.transport === 'stdio' && Boolean(view.editable.stdio.awsSso);

export const startProtectedSignIn = async (view: ProtectedConnectionView, signal: AbortSignal): Promise<StartedSignIn> => {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(40_000)]);
  if (usesAwsSso(view)) {
    const result = await startProtectedAwsSso(view.id, { expectedRevision: view.revision }, bounded);
    return { provider: 'aws', attempt: result.attempt, expires: result.expiresAt, authorizationUrl: result.verificationUriComplete, userCode: result.userCode };
  }
  const result = await startProtectedOAuth(view.id, { expectedRevision: view.revision }, bounded);
  return { provider: 'oauth', attempt: result.attempt, expires: Date.now() + OAUTH_ATTEMPT_MS, authorizationUrl: result.authorizationUrl, userCode: null };
};

export const useDescribeProtectedError = () => {
  const { t } = useI18n();
  return React.useCallback((error: Error) => {
    if (error instanceof ProtectedMcpRequestError) {
      const key = ERROR_KEYS.get(error.code) ?? (error.status === 501 ? ERROR_KEYS.get('unsupported_host') : undefined);
      if (key) return t(key);
    }
    return error.message;
  }, [t]);
};

export const reconnectProtectedNames = async (names: readonly string[], directory: string | null, isCurrent: () => boolean): Promise<void> => {
  await Promise.allSettled(names.map(async (name) => {
    await useMcpStore.getState().disconnect(name, directory);
    if (isCurrent()) await useMcpStore.getState().connect(name, directory);
  }));
  if (isCurrent()) await useMcpStore.getState().refresh({ directory, silent: true });
};

export const returnsToOpenChamber = (authorizationUrl: string): boolean => {
  const redirect = URL.parse(URL.parse(authorizationUrl)?.searchParams.get('redirect_uri') ?? '');
  return redirect?.pathname.endsWith('/api/protected-mcp/oauth/callback') === true
    && (loopbackCallbackMode(authorizationUrl) === null || reachesServerOnThisMachine());
};
