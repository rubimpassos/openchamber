import { z } from 'zod';
import { canUseElectronDesktopIPC, invokeDesktop } from '@/lib/desktop';

export const receiveOAuthRedirect = async (
  authorizationUrl: string,
  signal: AbortSignal,
): Promise<{ address: Promise<string | null> } | null> => {
  if (!canUseElectronDesktopIPC()) return null;
  const args = { authorizationUrl };
  const warn = (error: Error) => {
    console.warn('The desktop app could not receive the sign-in:', error);
    return null;
  };
  if (await invokeDesktop('desktop_open_oauth_redirect', args).catch(warn) !== true) return null;
  const release = () => { void invokeDesktop('desktop_release_oauth_redirect', args).catch(warn); };
  if (signal.aborted) {
    release();
    return null;
  }
  signal.addEventListener('abort', release, { once: true });
  const address = invokeDesktop('desktop_wait_oauth_redirect', args).then((answer) => {
    signal.removeEventListener('abort', release);
    const landed = z.string().nullable().catch(null).parse(answer);
    if (landed) void invokeDesktop('desktop_focus_window').catch(warn);
    return landed;
  }, warn);
  return { address };
};
