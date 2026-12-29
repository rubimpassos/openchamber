import React from 'react';
import { Button } from '@/components/ui/button';
import { SettingsSection, SETTINGS_HELPER_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import type { useProtectedMcp } from './protectedMcp';
import { useProtectedMcpSignIn } from '@/hooks/useProtectedMcpSignIn';
import { ProtectedSignInProgress } from './ProtectedSignInProgress';
import { startProtectedSignIn, usesAwsSso } from './protectedMcpSignIn';
import type { useProtectedPageState } from './protectedMcpPageState';
import type { useProtectedPageActions } from './protectedMcpPageActions';

type Props = {
  readonly state: ReturnType<typeof useProtectedPageState>;
  readonly actions: ReturnType<typeof useProtectedPageActions>;
  readonly reloadProtected: ReturnType<typeof useProtectedMcp>['reload'];
  readonly autoStart: boolean;
};

export function ProtectedMcpCredentials({ state, actions, reloadProtected, autoStart }: Props) {
  const { t, locale } = useI18n();
  const { id, saved, savedRef, conflict, conflictRef, busy, failure, signInState, alive, flowGeneration, describeError, recordFailure, load, serialize } = state;
  const { configurationDirty, typedSecrets, reconnectInUse, refreshRuntime } = actions;
  const blocked = busy || conflict || configurationDirty || typedSecrets;
  const onFinished = React.useCallback(async (result: string, generation: number) => {
    const view = await load(generation);
    if (!alive.current || generation !== flowGeneration.current) return;
    if (result === 'authorized' && view) await reconnectInUse(view);
    else refreshRuntime();
    void reloadProtected();
  }, [alive, flowGeneration, load, reconnectInUse, refreshRuntime, reloadProtected]);
  const signsIn = saved !== null && (usesAwsSso(saved)
    || Boolean(saved.editable.transport === 'stdio' ? saved.editable.stdio.oauth : saved.editable.http.oauth));
  const signIn = useProtectedMcpSignIn(signInState, {
    begin: (signal) => serialize(async () => {
      const view = savedRef.current;
      return view && !conflictRef.current && !signal.aborted ? startProtectedSignIn(view, signal) : null;
    }),
    onFinished, describeError, recordFailure,
    autoStart: autoStart && id !== null && signsIn && !blocked,
  });

  if (!saved) return null;
  const authorization = usesAwsSso(saved) ? saved.awsSso : saved.oauth;
  const credentialStatus = () => {
    switch (saved.credential) {
      case 'none': return t('settings.mcp.protectedPage.credentials.none');
      case 'stored': return t('settings.mcp.protectedPage.credentials.stored');
      case 'missing': return t('settings.mcp.protectedPage.credentials.missing', { labels: Object.entries(saved.secrets).filter(([, value]) => !value.set).map(([slot]) => slot).join(', ') });
      case 'authorization_required': return t('settings.mcp.protectedPage.credentials.needsSignIn');
      case 'authorized': return authorization?.expiresAt
        ? t('settings.mcp.protectedPage.credentials.until', { time: new Date(authorization.expiresAt).toLocaleString(locale) })
        : t('settings.mcp.protectedPage.credentials.signedIn');
      default: { const unhandled: never = saved.credential; return unhandled; }
    }
  };
  const account = saved.oauth?.authorized ? saved.oauth.account : null;
  return <SettingsSection title={t('settings.mcp.protectedPage.credentials.title')} divider={false} contentClassName="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="min-w-0">
        <p className={SETTINGS_HELPER_CLASS}>{credentialStatus()}</p>
        {account ? <p className={SETTINGS_HELPER_CLASS}>{t('settings.mcp.protectedPage.credentials.account', { account })}</p> : null}
      </div>
      {signsIn && signInState.flow.kind === 'idle' ? <Button size="sm" variant={authorization?.authorized ? 'outline' : 'default'} onClick={() => void signIn.start()} disabled={blocked}>
        {t(authorization?.authorized ? 'settings.mcp.protectedPage.actions.signInAgain' : 'settings.mcp.protectedPage.actions.signIn')}
      </Button> : null}
    </div>
    {signsIn ? <ProtectedSignInProgress state={signInState} signIn={signIn} failure={failure} /> : null}
  </SettingsSection>;
}
