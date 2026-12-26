import { createHash } from 'node:crypto';
import { isBoolean, isPlainObject, isString } from '../../shared/guards.js';
import { assertNever, isConnectionName } from './contract.js';
import { parseHttp } from './definition-http.js';
import { parsePolicy } from './definition-policy.js';
import { parseStdio } from './definition-stdio.js';
import type { ConnectionDefinition, EnvironmentValue, HeaderValue, OAuthDefinition } from './definition-types.js';
import type { JsonValue } from '../../shared/json-values.js';
import { fail, onlyKeys, plainText } from './definition-values.js';
export { LOOPBACK_HOSTS } from './definition-values.js';

export function parseDefinition(input: JsonValue | undefined): ConnectionDefinition {
  if (!isPlainObject(input)) fail('invalid_definition');
  onlyKeys(input, ['name', 'enabled', 'transport', 'stdio', 'http', 'policy', 'instructions'], 'definition');
  if (!isConnectionName(input.name)) fail('invalid_name', 'name');
  if (input.enabled !== undefined && !isBoolean(input.enabled)) fail('invalid_definition', 'enabled');
  const instructions = input.instructions === undefined ? undefined : plainText(input.instructions, 'instructions');
  if (instructions !== undefined && Buffer.byteLength(instructions, 'utf8') > 4096) fail('invalid_definition', 'instructions');
  const common = { name: input.name, enabled: input.enabled !== false };
  const base = instructions === undefined ? common : { ...common, instructions };
  switch (input.transport) {
    case 'stdio': {
      if (input.http !== undefined) fail('invalid_definition', 'http');
      const stdio = parseStdio(input.stdio);
      return { ...base, transport: 'stdio', stdio, policy: parsePolicy(input.policy) };
    }
    case 'http': {
      if (input.stdio !== undefined) fail('invalid_definition', 'stdio');
      const http = parseHttp(input.http);
      return { ...base, transport: 'http', http, policy: parsePolicy(input.policy) };
    }
    default:
      return fail('invalid_transport', 'transport');
  }
}

export function secretSlots(definition: ConnectionDefinition): string[] {
  const slots = new Set<string>();
  const collect = (value: EnvironmentValue | HeaderValue | undefined): void => {
    if (!isPlainObject(value)) return;
    if ('secret' in value && isString(value.secret)) slots.add(value.secret);
    if ('secretFile' in value && isString(value.secretFile)) slots.add(value.secretFile);
  };
  switch (definition.transport) {
    case 'stdio':
      Object.values(definition.stdio.env).forEach(collect);
      break;
    case 'http':
      Object.values(definition.http.headers).forEach(collect);
      break;
    default:
      return assertNever(definition);
  }
  collect(oauthSettings(definition)?.oauth.clientSecret);
  return [...slots].sort();
}

/** The OAuth settings of either transport; `resource` is the URL an HTTP connection's tokens are for. */
export function oauthSettings(definition: ConnectionDefinition): { readonly oauth: OAuthDefinition; readonly resource: string | null } | null {
  switch (definition.transport) {
    case 'stdio': return definition.stdio.oauth ? { oauth: definition.stdio.oauth, resource: null } : null;
    case 'http': return definition.http.oauth ? { oauth: definition.http.oauth, resource: definition.http.url } : null;
    default: return assertNever(definition);
  }
}

type CanonicalValue = null | boolean | number | string | readonly CanonicalValue[] | { readonly [key: string]: CanonicalValue | undefined };

function canonicalJson(value: CanonicalValue | undefined): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return `${JSON.stringify(value)}`;
}

export function destinationFingerprint(definition: ConnectionDefinition): string {
  switch (definition.transport) {
    case 'stdio': {
      // Stdio connections without OAuth keep the fingerprint they were stored with.
      const base = { transport: 'stdio', command: definition.stdio.command, args: definition.stdio.args, env: definition.stdio.env };
      const destination = definition.stdio.oauth ? { ...base, oauth: definition.stdio.oauth } : base;
      return createHash('sha256').update(canonicalJson(destination)).digest('hex');
    }
    case 'http':
      return createHash('sha256').update(canonicalJson({ transport: 'http', url: definition.http.url, headers: definition.http.headers, oauth: definition.http.oauth ?? null })).digest('hex');
    default:
      return assertNever(definition);
  }
}
