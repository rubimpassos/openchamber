import { isString } from '../../shared/guards.js';
import { ProtectedMcpError } from './contract.js';
import type { JsonValue } from '../../shared/json-values.js';

// external: https://docs.aws.amazon.com/agent-toolkit/latest/userguide/oauth-authentication.html AWS registers a client it has not approved only with a localhost or 127.0.0.1 address.
export const acceptsOnlyLoopbackRedirect = (url: string | null): boolean => (
  url !== null && URL.canParse(url) && /^aws-mcp\.[a-z0-9-]+\.api\.aws$/.test(new URL(url).hostname)
);

export const LOOPBACK_REDIRECT_URI = 'http://127.0.0.1:19877/callback';

export function parseRedirectUri(value: JsonValue | undefined, field: string | null = null): string {
  if (isString(value) && value.length <= 2048) {
    try {
      const url = new URL(value);
      if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.hash) return url.href;
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
  }
  throw new ProtectedMcpError('invalid_redirect_uri', { message: field ? `invalid_redirect_uri: ${field}` : 'invalid_redirect_uri' });
}
