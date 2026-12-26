import React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { BusyDots } from '@/components/ui/busy-dots';
import { toast } from '@/components/ui';
import { SettingsSection, SettingsStackedField, SETTINGS_HELPER_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { openExternalUrl } from '@/lib/url';
import { copyTextToClipboard } from '@/lib/clipboard';
import { startProtectedOAuth, getProtectedOAuthAttempt, completeProtectedOAuthFromAddress, startProtectedAwsSso, getProtectedAwsSsoAttempt, type useProtectedMcp } from './protectedMcp';
import { ERROR_KEYS } from './protectedMcpPageTypes';
import { Field } from './protectedMcpFields';
import type { useProtectedPageState } from './protectedMcpPageState';
import type { useProtectedPageActions } from './protectedMcpPageActions';

type Props = {
  readonly state: ReturnType<typeof useProtectedPageState>;
  readonly actions: ReturnType<typeof useProtectedPageActions>;
  readonly reloadProtected: ReturnType<typeof useProtectedMcp>['reload'];
};

/** Authorization retains its attempt until completion, cancellation, or expiry. */
export function ProtectedMcpCredentials({ state, actions, reloadProtected }: Props) {
  const { t, locale } = useI18n();
  const { id, saved, savedRef, conflict, conflictRef, busy, setConfirm, failure, flow, setFlow, address, setAddress,
    outcome, setOutcome, alive, flowGeneration, describeError, recordFailure, load, serialize } = state;
  const { configurationDirty, typedSecrets, controlsDisabled, reconnectInUse, refreshRuntime } = actions;
  const starting = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => starting.current?.abort(), []);
  const finishOutcome = React.useCallback(async (result: string) => {
    const generation = flowGeneration.current;
    setAddress('');
    setOutcome(result);
    const view = await load(generation);
    if (!alive.current || generation !== flowGeneration.current) return;
    if (result === 'authorized' && view) await reconnectInUse(view);
    else refreshRuntime();
    void reloadProtected();
    if (alive.current && generation === flowGeneration.current) setFlow({ kind: 'idle' });
  }, [alive, flowGeneration, load, reloadProtected, reconnectInUse, refreshRuntime, setAddress, setFlow, setOutcome]);

  React.useEffect(() => {
    if (flow.kind !== 'waiting') return;
    const generation = flowGeneration.current;
    const controller = new AbortController();
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const expired = flow.provider === 'aws' ? 'aws_sso_expired' : 'oauth_state_invalid';
    const timeout = setTimeout(() => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
      void finishOutcome(expired);
    }, Math.max(0, flow.expires - Date.now()));
    const poll = async () => {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
        const result = flow.provider === 'aws'
          ? await getProtectedAwsSsoAttempt(flow.attempt, signal) : await getProtectedOAuthAttempt(flow.attempt, signal);
        if (stopped || generation !== flowGeneration.current) return;
        switch (result.status) {
          case 'pending': timer = setTimeout(() => void poll(), 1500); return;
          case 'done':
          case 'unknown':
            stopped = true;
            clearTimeout(timeout);
            await finishOutcome(result.status === 'done' ? result.outcome ?? expired : expired);
            return;
          default: { const unhandled: never = result.status; return unhandled; }
        }
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        if (stopped || generation !== flowGeneration.current) return;
        setOutcome(describeError(error));
        timer = setTimeout(() => void poll(), 1500);
      }
    };
    timer = setTimeout(() => void poll(), 1500);
    return () => { stopped = true; controller.abort(); clearTimeout(timer); clearTimeout(timeout); };
  }, [describeError, finishOutcome, flow, flowGeneration, setOutcome]);

  const signIn = async () => {
    if (!id || configurationDirty || typedSecrets || conflict || busy || flow.kind !== 'idle' || starting.current) return;
    const generation = ++flowGeneration.current;
    const controller = new AbortController();
    starting.current = controller;
    setFlow({ kind: 'starting' });
    setOutcome(null);
    try {
      const started = await serialize(async () => {
        const view = savedRef.current;
        if (!view || conflictRef.current || controller.signal.aborted) return null;
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(40_000)]);
        if (view.editable.transport === 'stdio' && view.editable.stdio.awsSso) {
          const result = await startProtectedAwsSso(id, { expectedRevision: view.revision }, signal);
          return { kind: 'waiting', provider: 'aws', attempt: result.attempt, expires: result.expiresAt,
            authorizationUrl: result.verificationUriComplete, userCode: result.userCode } as const;
        }
        const result = await startProtectedOAuth(id, { expectedRevision: view.revision }, signal);
        return { kind: 'waiting', provider: 'oauth', attempt: result.attempt, expires: Date.now() + 600_000,
          authorizationUrl: result.authorizationUrl, userCode: null } as const;
      });
      if (!alive.current || generation !== flowGeneration.current) return;
      if (!started) { setFlow({ kind: 'idle' }); return; }
      setFlow(started);
      await openExternalUrl(started.authorizationUrl);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      if (!alive.current || generation !== flowGeneration.current) return;
      setFlow({ kind: 'idle' });
      toast.error(recordFailure(error));
    } finally { if (starting.current === controller) starting.current = null; }
  };
  const paste = async () => {
    if (flow.kind !== 'waiting' || flow.provider !== 'oauth' || !address.trim()) return;
    const waiting = flow;
    const generation = ++flowGeneration.current;
    setFlow({ ...waiting, kind: 'finishing' });
    try {
      const result = await completeProtectedOAuthFromAddress(address.trim());
      if (!alive.current || generation !== flowGeneration.current) return;
      if (result.outcome === 'authorized') { await finishOutcome(result.outcome); return; }
      // A callback may already have consumed the pasted address.
      const attempt = await getProtectedOAuthAttempt(waiting.attempt);
      if (!alive.current || generation !== flowGeneration.current) return;
      switch (attempt.status) {
        case 'done': await finishOutcome(attempt.outcome ?? 'oauth_state_invalid'); return;
        case 'unknown': await finishOutcome('oauth_state_invalid'); return;
        case 'pending': setOutcome(result.outcome); setFlow(waiting); return;
        default: { const unhandled: never = attempt.status; return unhandled; }
      }
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      if (!alive.current || generation !== flowGeneration.current) return;
      toast.error(recordFailure(error));
      setFlow(waiting);
    }
  };

  if (!saved) return null;
  const aws = saved.editable.transport === 'stdio' && Boolean(saved.editable.stdio.awsSso);
  const authorization = aws ? saved.awsSso : saved.oauth;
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
  const outcomeKey = outcome === 'authorized' ? 'settings.mcp.protectedPage.credentials.signedIn' : outcome ? ERROR_KEYS.get(outcome) : null;
  const savedOAuth = saved.editable.transport === 'stdio' ? saved.editable.stdio.oauth : saved.editable.http.oauth;
  const account = saved.oauth?.authorized ? saved.oauth.account : null;
  return <SettingsSection title={t('settings.mcp.protectedPage.credentials.title')} contentClassName="space-y-3">
    <p className={SETTINGS_HELPER_CLASS}>{credentialStatus()}</p>
    {account ? <p className={SETTINGS_HELPER_CLASS}>{t('settings.mcp.protectedPage.credentials.account', { account })}</p> : null}
    {aws || savedOAuth ? <>
      {flow.kind === 'idle' ? <Button size="sm" onClick={() => void signIn()} disabled={busy || conflict || configurationDirty || typedSecrets}>{t(authorization?.authorized ? 'settings.mcp.protectedPage.actions.signInAgain' : 'settings.mcp.protectedPage.actions.signIn')}</Button> : <>
        {savedOAuth?.redirectUri ? <p className={SETTINGS_HELPER_CLASS}>{t('settings.mcp.protectedPage.redirectHelp')}</p> : null}
        {flow.kind === 'waiting' || flow.kind === 'finishing' ? <>
          {flow.userCode ? <SettingsStackedField label={t('settings.mcp.protectedPage.aws.code')}>
            <div className="flex min-w-0 items-center gap-2">
              <Input value={flow.userCode} readOnly aria-label={t('settings.mcp.protectedPage.aws.code')} dir="ltr" className="min-w-0 flex-1 font-mono typography-meta" />
              <Button variant="outline" size="sm" onClick={async () => {
                const copied = await copyTextToClipboard(flow.userCode ?? '');
                if (copied.ok) toast.success(t('settings.mcp.protectedPage.aws.codeCopied'));
                else toast.error(t('settings.mcp.protectedPage.aws.codeCopyFailed'));
              }}>{t('settings.providers.page.actions.copy')}</Button>
            </div>
          </SettingsStackedField> : null}
          <SettingsStackedField label={t('settings.providers.page.auth.oauth.linkLabel')}>
            <div className="flex min-w-0 items-center gap-2">
              <Input value={flow.authorizationUrl} readOnly inputSize="compact" aria-label={t('settings.providers.page.auth.oauth.linkLabel')} dir="ltr" className="min-w-0 flex-1 font-mono typography-meta" />
              <div className="flex shrink-0 gap-1">
                <Button variant="outline" size="sm" onClick={() => void openExternalUrl(flow.authorizationUrl)}>{t('settings.providers.page.actions.open')}</Button>
                <Button variant="outline" size="sm" onClick={async () => {
                  const copied = await copyTextToClipboard(flow.authorizationUrl);
                  if (copied.ok) toast.success(t('settings.providers.page.toast.oauthLinkCopied'));
                  else toast.error(t('settings.providers.page.toast.oauthLinkCopyFailed'));
                }}>{t('settings.providers.page.actions.copy')}</Button>
              </div>
            </div>
          </SettingsStackedField>
          {flow.provider === 'oauth' ? <Field path="oauth.address" label={t('settings.mcp.protectedPage.address')} failure={failure}>
            <Input value={address} aria-label={t('settings.mcp.protectedPage.address')} dir="ltr" disabled={flow.kind === 'finishing'} onChange={(event) => setAddress(event.target.value)} className="font-mono typography-meta" />
            <Button size="sm" className="self-start" onClick={() => void paste()} disabled={!address.trim() || flow.kind === 'finishing'}>{t('settings.mcp.protectedPage.actions.finish')}</Button>
          </Field> : null}
        </> : null}
        <div className="flex flex-wrap items-center gap-2"><span className={SETTINGS_HELPER_CLASS}>{t('settings.mcp.protectedPage.waiting')}<BusyDots /></span><Button variant="ghost" size="sm" onClick={() => { flowGeneration.current += 1; starting.current?.abort(); starting.current = null; setFlow({ kind: 'idle' }); setAddress(''); setOutcome(null); }}>{t('settings.common.actions.cancel')}</Button></div>
      </>}
      <p aria-live="polite" className={`${SETTINGS_HELPER_CLASS} min-h-5`}>{outcomeKey ? t(outcomeKey) : outcome}</p>
    </> : null}
    <Button variant="outline" size="sm" onClick={() => setConfirm('revoke')} disabled={controlsDisabled || configurationDirty || typedSecrets || conflict}>{t('settings.mcp.protectedPage.actions.forget')}</Button>
  </SettingsSection>;
}
