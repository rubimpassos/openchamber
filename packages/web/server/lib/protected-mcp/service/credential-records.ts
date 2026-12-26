import fs from 'node:fs/promises';
import path from 'node:path';
import { isPlainObject, isString } from '../../shared/guards.js';
import type { JsonObject, JsonValue } from '../../shared/json-values.js';
import { isConnectionId } from './contract.js';
import type { ConnectionId, CredentialState } from './contract.js';
import type { StoredDefinition } from './definition-types.js';
import { oauthSettings, secretSlots } from './definitions.js';
import { awsSsoRecord } from './aws-sso-storage.js';

export type CredentialRecord = Readonly<JsonObject> & {
  readonly fingerprint: string; readonly secrets: Readonly<JsonObject>;
};
const isJsonObject = (value: JsonValue | undefined): value is JsonObject => isPlainObject(value);
const isCredentialRecord = (value: JsonValue): value is CredentialRecord =>
  isJsonObject(value) && isString(value.fingerprint) && isJsonObject(value.secrets);
const oauthTokens = (record: CredentialRecord | null) => isJsonObject(record?.oauth) ? record.oauth.tokens : undefined;

export async function readCredentialRecords(directory: string, definitions: ReadonlyMap<ConnectionId, StoredDefinition>) {
  const credentials = new Map<ConnectionId, CredentialRecord>();
  for (const name of await fs.readdir(directory)) {
    const id = name.replace(/\.json$/, '');
    const file = path.join(directory, name);
    if (!name.endsWith('.json') || !isConnectionId(id) || !definitions.has(id)) {
      await fs.rm(file, { force: true });
      continue;
    }
    let record: JsonValue;
    try { record = JSON.parse(await fs.readFile(file, 'utf8')); }
    catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue;
      throw error;
    }
    if (isCredentialRecord(record)) credentials.set(id, record);
  }
  return credentials;
}

export function credentialState(definition: StoredDefinition, record: CredentialRecord | null, now: number): CredentialState {
  const slots = secretSlots(definition);
  const secretsReady = slots.every((slot) => isString(record?.secrets[slot]));
  if (oauthSettings(definition)) {
    if (!oauthTokens(record)) return 'authorization_required';
    return definition.transport === 'http' || secretsReady ? 'authorized' : 'missing';
  }
  if (definition.transport === 'stdio' && definition.stdio.awsSso) {
    const tokens = awsSsoRecord(record?.awsSso).tokens;
    if (!tokens || tokens.expiresAt <= now) return 'authorization_required';
    return secretsReady ? 'authorized' : 'missing';
  }
  if (slots.length === 0) return 'none';
  return secretsReady ? 'stored' : 'missing';
}

export function credentialView(definition: StoredDefinition, record: CredentialRecord | null, now: number) {
  const secrets: Record<string, { readonly set: boolean }> = {};
  for (const slot of secretSlots(definition)) secrets[slot] = { set: Boolean(record && isString(record.secrets[slot])) };
  const { id: _id, revision: _revision, ...editable } = structuredClone(definition);
  const view = { ...structuredClone(definition), secrets, credential: credentialState(definition, record, now), editable };
  if (oauthSettings(definition)) {
    const tokens = oauthTokens(record);
    const granted = isJsonObject(tokens) ? tokens : {};
    return { ...view, oauth: { authorized: Boolean(tokens), expiresAt: granted.expiresAt ?? null, scope: granted.scope ?? null, account: granted.account ?? null } };
  }
  if (definition.transport === 'stdio' && definition.stdio.awsSso) {
    const tokens = awsSsoRecord(record?.awsSso).tokens;
    return { ...view, awsSso: { authorized: Boolean(tokens && tokens.expiresAt > now), expiresAt: tokens?.expiresAt ?? null } };
  }
  return view;
}
