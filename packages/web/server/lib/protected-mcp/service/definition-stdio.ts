import path from 'node:path';
import { isPlainObject, isString } from '../../shared/guards.js';
import type { EnvironmentValue, OAuthDelivery, PackageCommand, StateReference, StdioDefinition } from './definition-types.js';
import { parseOAuth } from './definition-oauth.js';
import { fail, MAX_ITEMS, onlyKeys, plainText, relativeStatePath, slotReference } from './definition-values.js';
import type { JsonValue } from '../../shared/json-values.js';
import { parseAwsSso } from './definition-aws-sso.js';

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const BIN_NAME = /^[A-Za-z0-9._-]{1,128}$/;
const RESERVED_ENVIRONMENT = new Set([
  'PATH', 'HOME', 'TMPDIR', 'NODE_OPTIONS', 'NODE_PATH', 'NODE_EXTRA_CA_CERTS', 'LD_PRELOAD', 'LD_LIBRARY_PATH',
  'LD_AUDIT', 'PYTHONPATH', 'PYTHONHOME', 'PYTHONSTARTUP', 'PERL5LIB', 'PERL5OPT', 'RUBYLIB', 'RUBYOPT',
  'BASH_ENV', 'ENV', 'GIT_EXEC_PATH', 'GCONV_PATH',
]);
const isOAuthDelivery = (value: JsonValue | undefined): value is OAuthDelivery => value === 'workspace-mcp' || value === 'account';
const deliversOAuth = (value: EnvironmentValue): boolean => !isString(value) && 'oauth' in value;

function parseArgument(value: JsonValue | undefined, field: string): string | StateReference {
  if (isString(value)) return plainText(value, field);
  if (!isPlainObject(value)) fail('invalid_definition', field);
  if ('secret' in value || 'secretFile' in value || 'oauth' in value) fail('secret_in_arguments', field);
  onlyKeys(value, ['state'], field);
  return { state: relativeStatePath(value.state, field) };
}

function parseEnvironmentValue(value: JsonValue | undefined, field: string): EnvironmentValue {
  if (isString(value)) return plainText(value, field);
  if (!isPlainObject(value)) fail('invalid_definition', field);
  const [kind] = Object.keys(value);
  if (Object.keys(value).length !== 1) fail('invalid_definition', field);
  switch (kind) {
    case 'secret': return { secret: slotReference(value, 'secret', field) };
    case 'secretFile': return { secretFile: slotReference(value, 'secretFile', field) };
    case 'state': return { state: relativeStatePath(value.state, field) };
    case 'oauth': {
      if (!isOAuthDelivery(value.oauth)) fail('invalid_definition', field);
      return { oauth: value.oauth };
    }
    default: return fail('invalid_definition', field);
  }
}

function parseCommand(value: JsonValue | undefined): string | PackageCommand {
  if (isString(value)) {
    if (!path.isAbsolute(value) || path.normalize(value) !== value || value.includes('\0')) fail('invalid_command', 'stdio.command');
    return value;
  }
  if (!isPlainObject(value)) fail('invalid_command', 'stdio.command');
  onlyKeys(value, ['package', 'version', 'bin'], 'stdio.command');
  if (!isString(value.package) || !PACKAGE_NAME.test(value.package) || value.package.length > 214) fail('invalid_package', 'stdio.command.package');
  if (!isString(value.version) || !EXACT_VERSION.test(value.version)) fail('invalid_package', 'stdio.command.version');
  if (!isString(value.bin) || !BIN_NAME.test(value.bin)) fail('invalid_package', 'stdio.command.bin');
  return { package: value.package, version: value.version, bin: value.bin };
}

export function parseStdio(value: JsonValue | undefined): StdioDefinition {
  if (!isPlainObject(value)) fail('invalid_definition', 'stdio');
  onlyKeys(value, ['command', 'args', 'env', 'oauth', 'awsSso'], 'stdio');
  if (value.awsSso !== undefined && value.oauth !== undefined) fail('conflicting_authorization', 'stdio.awsSso');
  const args = value.args ?? [];
  if (!Array.isArray(args) || args.length > MAX_ITEMS) fail('invalid_definition', 'stdio.args');
  const env = value.env ?? {};
  if (!isPlainObject(env) || Object.keys(env).length > MAX_ITEMS) fail('invalid_definition', 'stdio.env');
  const parsedEnv: Record<string, EnvironmentValue> = {};
  for (const [name, item] of Object.entries(env)) {
    if (!ENV_NAME.test(name)) fail('invalid_definition', `stdio.env.${name}`);
    if (RESERVED_ENVIRONMENT.has(name) || name.startsWith('DYLD_')) fail('reserved_environment', `stdio.env.${name}`);
    parsedEnv[name] = parseEnvironmentValue(item, `stdio.env.${name}`);
  }
  const stdio = {
    command: parseCommand(value.command),
    args: args.map((item: JsonValue, index) => parseArgument(item, `stdio.args.${index}`)),
    env: parsedEnv,
  };
  const delivered = Object.entries(parsedEnv).filter(([, item]) => deliversOAuth(item)).map(([name]) => name);
  if (value.oauth === undefined) {
    if (delivered[0] !== undefined) fail('invalid_definition', `stdio.env.${delivered[0]}`);
    return value.awsSso === undefined ? stdio : { ...stdio, awsSso: parseAwsSso(value.awsSso) };
  }
  const oauth = parseOAuth(value.oauth, 'stdio.oauth');
  // A worker has no URL to discover its authorization server from.
  if (oauth.issuer === undefined) fail('invalid_definition', 'stdio.oauth.issuer');
  if (delivered.length === 0) fail('oauth_delivery_required', 'stdio.env');
  return { ...stdio, oauth };
}
