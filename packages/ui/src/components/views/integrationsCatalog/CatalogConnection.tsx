import React from 'react';
import { Button, ButtonFeedback } from '@/components/ui/button';
import { McpAdvanced } from '@/components/sections/mcp/McpAdvancedSection';
import { McpOAuthSignIn } from '@/components/sections/mcp/McpOAuthSignIn';
import { McpStatusLabel } from '@/components/sections/mcp/McpServerControls';
import { MCP_STATE_LABELS, type McpServerState } from '@/components/sections/mcp/mcpServerState';
import { getProtectedConnection, type ProtectedConnection } from '@/components/sections/mcp/protectedMcp';
import { reconnectProtectedNames, startProtectedSignIn, useDescribeProtectedError } from '@/components/sections/mcp/protectedMcpSignIn';
import { ProtectedSignInProgress } from '@/components/sections/mcp/ProtectedSignInProgress';
import { useProtectedMcpAccount } from '@/hooks/useProtectedMcpAccount';
import { useProtectedMcpSignIn, useProtectedMcpSignInState } from '@/hooks/useProtectedMcpSignIn';
import { useI18n, type I18nKey } from '@/lib/i18n';
import type { CatalogEntry, CatalogMcpComponent } from '@/lib/integrations-catalog/registry';
import { useMcpStore } from '@/stores/useMcpStore';

export function CatalogAdvanced({ keepMounted, children }: { readonly keepMounted?: boolean; readonly children: React.ReactNode }): React.ReactNode {
  const [open, setOpen] = React.useState(false);
  return <McpAdvanced open={open} onOpenChange={setOpen} keepMounted={keepMounted} contentClassName="space-y-3 pt-2">{children}</McpAdvanced>;
}

type SignInProps = {
  readonly name: string;
  readonly directory: string | null;
  readonly autoStart: boolean;
  readonly label: string;
  readonly primary: boolean;
  readonly onActiveChange: (active: boolean) => void;
};

function ProtectedSignIn({ connectionId, name, directory, usedIn, autoStart, label, primary, onActiveChange, onFinished }: SignInProps & {
  readonly connectionId: string;
  readonly usedIn: readonly string[];
  readonly onFinished: () => Promise<void>;
}): React.ReactNode {
  const state = useProtectedMcpSignInState();
  const describeError = useDescribeProtectedError();
  const { alive } = state;
  const finished = React.useCallback(async (outcome: string) => {
    if (outcome === 'authorized') {
      await Promise.all((usedIn.length ? usedIn : [directory]).map((used) => reconnectProtectedNames([name], used, () => alive.current)));
    }
    await onFinished();
  }, [alive, directory, name, onFinished, usedIn]);
  const signIn = useProtectedMcpSignIn(state, {
    begin: async (signal) => startProtectedSignIn(await getProtectedConnection(connectionId), signal),
    onFinished: finished,
    recordFailure: describeError,
    describeError,
    autoStart,
    onActiveChange,
  });
  return <div className="space-y-3">
    {state.flow.kind === 'idle' ? <Button size="sm" variant={primary ? 'default' : 'outline'} onClick={() => void signIn.start()}>{label}</Button> : null}
    <ProtectedSignInProgress state={state} signIn={signIn} />
  </div>;
}

type Props = {
  readonly entry: CatalogEntry;
  readonly mcp: CatalogMcpComponent;
  readonly directory: string | null;
  readonly state: McpServerState;
  readonly error: string | undefined;
  readonly inputs: Record<string, string> | null;
  readonly connection: ProtectedConnection | null;
  readonly usedIn: { readonly directories: readonly string[]; readonly label: string | null } | null;
  readonly autoStart: boolean;
  readonly onProtectedChange: () => Promise<void>;
  readonly change: { readonly labelKey: I18nKey; readonly onSelect: () => void } | null;
  readonly onManage: () => void;
  readonly children: React.ReactNode;
};

export function CatalogConnection({
  entry, mcp, directory, state, error, inputs, connection, usedIn, autoStart, onProtectedChange, change, onManage, children,
}: Props): React.ReactNode {
  const { t } = useI18n();
  const account = useProtectedMcpAccount(connection);
  const [signingIn, setSigningIn] = React.useState<'card' | 'advanced' | null>(null);
  const onCardActive = React.useCallback((active: boolean) => setSigningIn(active ? 'card' : null), []);
  const [advancedUsed, setAdvancedUsed] = React.useState(false);
  const onAdvancedActive = React.useCallback((active: boolean) => {
    setSigningIn(active ? 'advanced' : null);
    if (active) setAdvancedUsed(true);
  }, []);
  const [retrying, setRetrying] = React.useState(false);
  const connect = useMcpStore((store) => store.connect);
  const refresh = useMcpStore((store) => store.refresh);

  const retry = async () => {
    setRetrying(true);
    try {
      await connect(entry.id, directory).catch(() => undefined);
      await refresh({ directory, silent: true });
    } finally {
      setRetrying(false);
    }
  };

  const [signInMissing, setSignInMissing] = React.useState(false);
  const onSignInMissing = React.useCallback(() => setSignInMissing(true), []);
  const oauth = mcp.auth === 'oauth';
  const needsSignIn = !signInMissing && (state === 'needs_sign_in' || (oauth && state === 'failed'));
  const canRetry = !needsSignIn && (state === 'needs_sign_in' || state === 'failed');
  // external: #5934 A connected server can still keep account tools behind sign-in, so it stays on offer.
  const offersSignInAgain = oauth && state === 'connected';
  const signIn = (place: 'card' | 'advanced', label: string) => {
    const shared = {
      directory, label, primary: place === 'card', autoStart: autoStart && place === 'card' && state === 'needs_sign_in',
      onActiveChange: place === 'card' ? onCardActive : onAdvancedActive,
    };
    return connection
      ? <ProtectedSignIn {...shared} name={entry.id} connectionId={connection.id} usedIn={usedIn?.directories ?? []} onFinished={onProtectedChange} />
      : <McpOAuthSignIn {...shared} serverName={entry.id} connectLabel={label} showStartButton={signingIn !== place} onUnavailable={onSignInMissing} onConnected={() => { void connect(entry.id, directory); }} />;
  };
  const label = state === 'unknown' ? null : MCP_STATE_LABELS[state];
  const manages = state === 'off' || state === 'off_here' || state === 'blocked' || state === 'needs_credential';

  return <>
    <div className="flex items-center justify-between gap-3">
      <span className="min-w-0 truncate text-sm font-medium text-foreground">{account ?? entry.name}</span>
      {label && signingIn !== 'card' ? <McpStatusLabel tone={label.tone}>{t(label.key)}</McpStatusLabel> : null}
    </div>
    {usedIn?.label ? <div className="flex items-center justify-between gap-3">
      <p className="min-w-0 text-sm text-muted-foreground">{usedIn.label}</p>
      {change ? <Button size="sm" variant="ghost" className="-me-2.5 shrink-0" onClick={change.onSelect}>{t(change.labelKey)}</Button> : null}
    </div> : null}
    {state === 'connected' && inputs && entry.connectedKey ? <p className="text-sm text-muted-foreground">{t(entry.connectedKey, inputs)}</p> : null}
    {state === 'failed' ? <p dir="auto" className="text-sm text-[var(--status-error-text)] wrap-anywhere">{error?.trim() || t('settings.mcp.page.status.description.failedDefault')}</p> : null}
    {signingIn === 'card' || (needsSignIn && signingIn === null) ? signIn('card', t(state === 'failed' ? 'settings.mcp.page.actions.signInAgain' : 'settings.mcp.page.actions.signIn')) : null}
    {canRetry && signingIn === null ? <Button size="sm" variant="outline" className="self-start" disabled={retrying} aria-busy={retrying} onClick={() => void retry()}>
      <ButtonFeedback state={retrying ? 'pending' : null}>{t('settings.providers.page.actions.tryAgain')}</ButtonFeedback>
    </Button> : null}
    {manages ? <Button size="sm" variant="outline" className="self-start" onClick={onManage}>{t('integrationsCatalog.action.manage')}</Button> : null}
    <CatalogAdvanced keepMounted={advancedUsed}>
      {children}
      {signingIn === 'advanced' || (offersSignInAgain && signingIn === null) ? signIn('advanced', t('settings.mcp.page.actions.signInAgain')) : null}
    </CatalogAdvanced>
  </>;
}
