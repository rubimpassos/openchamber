import { isPlainObject, isString } from '../../shared/guards.js';
import type { OAuthDefinition } from './definition-types.js';
import { fail, MAX_ITEMS, onlyKeys, parseUrl, plainText, slotReference } from './definition-values.js';
import { parseRedirectUri } from './oauth-redirect.js';
import type { JsonValue } from '../../shared/json-values.js';

type MutableOAuthDefinition = { -readonly [Key in keyof OAuthDefinition]: OAuthDefinition[Key] };

const OAUTH_SCOPE = /^[\x21\x23-\x5b\x5d-\x7e]{1,256}$/;
const PARAMETER_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_PARAMETERS = 16;
const RESERVED_PARAMETERS = new Set([
  'response_type', 'client_id', 'redirect_uri', 'scope', 'state', 'code_challenge', 'code_challenge_method', 'resource',
]);

function parseAuthorizationParams(value: JsonValue | undefined, field: string): Record<string, string> {
  if (!isPlainObject(value) || Object.keys(value).length > MAX_PARAMETERS) fail('invalid_definition', field);
  const parameters: Record<string, string> = {};
  for (const [name, item] of Object.entries(value)) {
    if (!PARAMETER_NAME.test(name) || RESERVED_PARAMETERS.has(name)) fail('invalid_definition', `${field}.${name}`);
    parameters[name] = plainText(item, `${field}.${name}`, { max: 512 });
  }
  return parameters;
}

export function parseOAuth(value: JsonValue | undefined, field: string): OAuthDefinition {
  if (!isPlainObject(value)) fail('invalid_definition', field);
  onlyKeys(value, ['scopes', 'clientId', 'clientSecret', 'issuer', 'redirectUri', 'authorizationParams'], field);
  const scopes = value.scopes ?? [];
  if (!Array.isArray(scopes) || scopes.length > MAX_ITEMS || !scopes.every((scope: JsonValue): scope is string => isString(scope) && OAUTH_SCOPE.test(scope))) {
    fail('invalid_definition', `${field}.scopes`);
  }
  const result: MutableOAuthDefinition = { scopes: [...scopes] };
  if (value.clientId !== undefined) result.clientId = plainText(value.clientId, `${field}.clientId`, { max: 512 });
  if (value.issuer !== undefined) result.issuer = parseUrl(value.issuer, `${field}.issuer`);
  if (value.redirectUri !== undefined) result.redirectUri = parseRedirectUri(value.redirectUri, `${field}.redirectUri`);
  if (value.clientSecret !== undefined) {
    if (!isPlainObject(value.clientSecret)) fail('invalid_definition', `${field}.clientSecret`);
    onlyKeys(value.clientSecret, ['secret'], `${field}.clientSecret`);
    result.clientSecret = { secret: slotReference(value.clientSecret, 'secret', `${field}.clientSecret`) };
  }
  if (value.authorizationParams !== undefined) result.authorizationParams = parseAuthorizationParams(value.authorizationParams, `${field}.authorizationParams`);
  return result;
}
