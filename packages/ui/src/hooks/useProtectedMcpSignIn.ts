import React from 'react';
import { toast } from '@/components/ui';
import { completeProtectedOAuthFromAddress, getProtectedAwsSsoAttempt, getProtectedOAuthAttempt } from '@/components/sections/mcp/protectedMcp';
import type { ProtectedSignInFlow } from '@/components/sections/mcp/protectedMcpPageTypes';
import { returnsToOpenChamber, type StartedSignIn, type WaitingSignIn } from '@/components/sections/mcp/protectedMcpSignIn';
import { loopbackCallbackMode } from '@/components/sections/providers/provider-oauth';
import { receiveOAuthRedirect } from '@/lib/oauth-redirect';
import { openExternalUrl } from '@/lib/url';

const POLL_INTERVAL_MS = 1500;

export const useProtectedMcpSignInState = () => {
  const [flow, setFlow] = React.useState<ProtectedSignInFlow>({ kind: 'idle' });
  const [address, setAddress] = React.useState('');
  const [outcome, setOutcome] = React.useState<string | null>(null);
  const alive = React.useRef(true);
  const flowGeneration = React.useRef(0);
  React.useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; flowGeneration.current += 1; };
  }, []);
  return { flow, setFlow, address, setAddress, outcome, setOutcome, alive, flowGeneration };
};

type SignInOptions = {
  readonly begin: (signal: AbortSignal) => Promise<StartedSignIn | null>;
  readonly onFinished: (outcome: string, generation: number) => Promise<void>;
  readonly recordFailure: (error: Error) => string;
  readonly describeError: (error: Error) => string;
  readonly autoStart?: boolean;
  readonly onActiveChange?: (active: boolean) => void;
};

export const useProtectedMcpSignIn = (state: ReturnType<typeof useProtectedMcpSignInState>, options: SignInOptions) => {
  const { flow, setFlow, address, setAddress, setOutcome, alive, flowGeneration } = state;
  const { begin, onFinished, recordFailure, describeError, autoStart, onActiveChange } = options;
  const attempt = React.useRef<AbortController | null>(null);
  const endAttempt = React.useCallback(() => {
    attempt.current?.abort();
    attempt.current = null;
  }, []);
  React.useEffect(() => endAttempt, [endAttempt]);
  const active = flow.kind !== 'idle';
  React.useEffect(() => {
    if (!active || !onActiveChange) return undefined;
    onActiveChange(true);
    return () => onActiveChange(false);
  }, [active, onActiveChange]);

  const finish = React.useCallback(async (result: string) => {
    const generation = flowGeneration.current;
    endAttempt();
    setAddress('');
    setOutcome(result);
    await onFinished(result, generation);
    if (alive.current && generation === flowGeneration.current) setFlow({ kind: 'idle' });
  }, [alive, endAttempt, flowGeneration, onFinished, setAddress, setFlow, setOutcome]);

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
      void finish(expired);
    }, Math.max(0, flow.expires - Date.now()));
    const poll = async () => {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
        const result = flow.provider === 'aws'
          ? await getProtectedAwsSsoAttempt(flow.attempt, signal) : await getProtectedOAuthAttempt(flow.attempt, signal);
        if (stopped || generation !== flowGeneration.current) return;
        switch (result.status) {
          case 'pending': timer = setTimeout(() => void poll(), POLL_INTERVAL_MS); return;
          case 'done':
          case 'unknown':
            stopped = true;
            clearTimeout(timeout);
            await finish(result.status === 'done' ? result.outcome ?? expired : expired);
            return;
          default: { const unhandled: never = result.status; return unhandled; }
        }
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        if (stopped || generation !== flowGeneration.current) return;
        setOutcome(describeError(error));
        timer = setTimeout(() => void poll(), POLL_INTERVAL_MS);
      }
    };
    timer = setTimeout(() => void poll(), POLL_INTERVAL_MS);
    return () => { stopped = true; controller.abort(); clearTimeout(timer); clearTimeout(timeout); };
  }, [describeError, finish, flow, flowGeneration, setOutcome]);

  const completeFrom = async (waiting: WaitingSignIn, landed: string) => {
    const generation = ++flowGeneration.current;
    setFlow({ ...waiting, kind: 'finishing' });
    try {
      const result = await completeProtectedOAuthFromAddress(landed);
      if (!alive.current || generation !== flowGeneration.current) return;
      if (result.outcome === 'authorized') { await finish(result.outcome); return; }
      const current = await getProtectedOAuthAttempt(waiting.attempt);
      if (!alive.current || generation !== flowGeneration.current) return;
      switch (current.status) {
        case 'done': await finish(current.outcome ?? 'oauth_state_invalid'); return;
        case 'unknown': await finish('oauth_state_invalid'); return;
        case 'pending': setOutcome(result.outcome); setFlow({ ...waiting, needsAddress: true }); return;
        default: { const unhandled: never = current.status; return unhandled; }
      }
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      if (!alive.current || generation !== flowGeneration.current) return;
      toast.error(recordFailure(error));
      setFlow({ ...waiting, needsAddress: true });
    }
  };

  const start = async () => {
    if (flow.kind !== 'idle' || attempt.current) return;
    const generation = ++flowGeneration.current;
    const controller = new AbortController();
    attempt.current = controller;
    const current = () => alive.current && generation === flowGeneration.current;
    setFlow({ kind: 'starting' });
    setOutcome(null);
    try {
      const started = await begin(controller.signal);
      if (!current()) return;
      if (!started) { endAttempt(); setFlow({ kind: 'idle' }); return; }
      const received = started.provider === 'oauth' && loopbackCallbackMode(started.authorizationUrl) === 'query' && !returnsToOpenChamber(started.authorizationUrl)
        ? await receiveOAuthRedirect(started.authorizationUrl, controller.signal) : null;
      if (!current()) return;
      const waiting: WaitingSignIn = {
        ...started, kind: 'waiting',
        needsAddress: started.provider === 'oauth' && !received && !returnsToOpenChamber(started.authorizationUrl),
      };
      setFlow(waiting);
      void received?.address.then((landed) => {
        if (landed && current()) void completeFrom(waiting, landed);
      });
      await openExternalUrl(started.authorizationUrl);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      if (!current()) return;
      endAttempt();
      setFlow({ kind: 'idle' });
      toast.error(recordFailure(error));
    }
  };

  const autoStarted = React.useRef(false);
  React.useEffect(() => {
    if (!autoStart || autoStarted.current) return undefined;
    let left = false;
    queueMicrotask(() => {
      if (left) return;
      autoStarted.current = true;
      void start();
    });
    return () => { left = true; };
  });

  const paste = async () => {
    if (flow.kind !== 'waiting' || flow.provider !== 'oauth' || !address.trim()) return;
    await completeFrom(flow, address.trim());
  };

  const cancel = () => {
    flowGeneration.current += 1;
    endAttempt();
    setFlow({ kind: 'idle' });
    setAddress('');
    setOutcome(null);
  };
  const askForAddress = () => { if (flow.kind === 'waiting') setFlow({ ...flow, needsAddress: true }); };

  return { start, paste, cancel, askForAddress };
};
