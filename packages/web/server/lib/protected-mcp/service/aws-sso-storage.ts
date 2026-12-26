import { isNumber, isPlainObject, isString } from '../../shared/guards.js';
import type { JsonValue } from '../../shared/json-values.js';

export type AwsSsoClient = {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly clientSecretExpiresAt: number;
};
export type AwsSsoTokens = { readonly accessToken: string; readonly expiresAt: number };
export type AwsSsoRecord = {
  readonly client: AwsSsoClient | null;
  readonly tokens: AwsSsoTokens | null;
  readonly generation: number;
};

export const positiveNumber = (value: JsonValue | undefined): value is number => isNumber(value) && Number.isSafeInteger(value) && value > 0;

export function awsSsoRecord(value: JsonValue | undefined): AwsSsoRecord {
  const record = isPlainObject(value) ? value : {};
  const client = record.client;
  const tokens = record.tokens;
  return {
    client: isPlainObject(client) && isString(client.clientId) && isString(client.clientSecret) && positiveNumber(client.clientSecretExpiresAt)
      ? { clientId: client.clientId, clientSecret: client.clientSecret, clientSecretExpiresAt: client.clientSecretExpiresAt } : null,
    tokens: isPlainObject(tokens) && isString(tokens.accessToken) && tokens.accessToken.length > 0 && positiveNumber(tokens.expiresAt)
      ? { accessToken: tokens.accessToken, expiresAt: tokens.expiresAt } : null,
    generation: isNumber(record.generation) && Number.isSafeInteger(record.generation) && record.generation >= 0 ? record.generation : 0,
  };
}
