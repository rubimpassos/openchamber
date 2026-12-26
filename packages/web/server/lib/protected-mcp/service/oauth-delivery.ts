import path from 'node:path';
import { isNumber, isString } from '../../shared/guards.js';
import type { JsonObject, JsonValue } from '../../shared/json-values.js';
import { assertNever, ProtectedMcpError } from './contract.js';
import type { OAuthDelivery, StoredDefinition } from './definition-types.js';
import { unavailableMessage } from './mcp-session.js';
import { oauthObject } from './oauth-storage.js';
import type { StoredOAuthTokens } from './oauth-storage.js';
import { ensurePrivateDirectory, writePrivateFile } from './state-files.js';

export type OAuthTokenSource = {
  readonly tokensFor: (definition: StoredDefinition, options?: { readonly refresh?: boolean }) => Promise<StoredOAuthTokens>;
};
type DeliveryOptions = {
  readonly definition: Extract<StoredDefinition, { transport: 'stdio' }>;
  readonly record: JsonValue | undefined;
  readonly oauth: OAuthTokenSource;
  readonly secretDirectory: string;
  readonly now: () => number;
};

// google-auth, which workspace-mcp uses, treats a token as expired 3 min 45 s before it expires.
const RENEW_MARGIN_MS = 5 * 60_000;

// urllib.parse.quote(account, safe='@._-'): the file name workspace-mcp looks up for an account.
const credentialFileName = (account: string) => `${encodeURIComponent(account).replace(/%40/g, '@')
  .replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)}.json`;

/**
 * Writes a session's access token where its worker reads it, and keeps it
 * fresh: `admit` renews the file before a request reaches the worker. The
 * worker never receives the refresh token or the client secret.
 */
export async function prepareOAuthDelivery({ definition, record, oauth, secretDirectory, now }: DeliveryOptions) {
  const expiring = (tokens: StoredOAuthTokens) => isNumber(tokens.expiresAt) && tokens.expiresAt - now() < RENEW_MARGIN_MS;
  const fresh = async () => {
    const stored = await oauth.tokensFor(definition);
    return expiring(stored) ? oauth.tokensFor(definition, { refresh: true }) : stored;
  };
  let current = await fresh();
  const { account } = current;
  if (!isString(account)) throw new ProtectedMcpError('oauth_account_unknown', { status: 409 });
  const grant = oauthObject(record);
  const client = oauthObject(grant?.client);
  const directory = path.join(secretDirectory, '.oauth');
  const file = path.join(directory, credentialFileName(account));
  const write = (tokens: StoredOAuthTokens) => writePrivateFile(file, `${JSON.stringify({
    token: tokens.accessToken,
    refresh_token: null,
    token_uri: isString(grant?.tokenEndpoint) ? grant.tokenEndpoint : null,
    client_id: isString(client?.clientId) ? client.clientId : null,
    client_secret: null,
    scopes: tokens.scope ? tokens.scope.split(' ').filter(Boolean) : [...(definition.stdio.oauth?.scopes ?? [])],
    expiry: isNumber(tokens.expiresAt) ? new Date(tokens.expiresAt).toISOString().slice(0, 19) : null,
  }, null, 2)}\n`);
  await ensurePrivateDirectory(directory);
  await write(current);
  const delivered = new Set([current.accessToken]);
  const renew = async () => {
    if (!expiring(current)) return;
    const next = await fresh();
    if (next.account !== account) throw new ProtectedMcpError('authorization_required', { status: 409 });
    await write(next);
    delivered.add(next.accessToken);
    current = next;
  };

  return {
    environment(kind: OAuthDelivery): string {
      switch (kind) {
        case 'workspace-mcp': return directory;
        case 'account': return account;
        default: return assertNever(kind);
      }
    },
    tokens: (): readonly string[] => [...delivered],
    /** Answers the request itself only when the delivered token expired and could not be renewed. */
    async admit(message: JsonObject): Promise<JsonObject | null> {
      const { id } = message;
      if (!isString(message.method) || id === undefined || id === null) return null;
      try {
        await renew();
        return null;
      } catch (error) {
        if (!isNumber(current.expiresAt) || current.expiresAt > now()) return null;
        const required = error instanceof ProtectedMcpError && error.code === 'authorization_required';
        return {
          jsonrpc: '2.0',
          id,
          error: required
            ? { code: -32001, message: unavailableMessage({ name: definition.name, reason: 'authorization_required' }) }
            : { code: -32603, message: 'The protected MCP service could not renew the OAuth sign-in of this connection.' },
        };
      }
    },
  };
}
