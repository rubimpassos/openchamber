import { isPlainObject, isString } from '../../shared/guards.js';
import type { JsonValue } from '../../shared/json-values.js';
import type { AwsSsoDefinition } from './definition-types.js';
import { fail, MAX_ITEMS, onlyKeys, parseUrl } from './definition-values.js';

export function parseAwsSso(value: JsonValue): AwsSsoDefinition {
  const field = 'stdio.awsSso';
  if (!isPlainObject(value)) fail('invalid_definition', field);
  onlyKeys(value, ['startUrl', 'region', 'profiles', 'defaultProfile'], field);
  const startUrl = parseUrl(value.startUrl, `${field}.startUrl`);
  if (!startUrl.startsWith('https:')) fail('insecure_url', `${field}.startUrl`);
  if (!isString(value.region) || !/^[a-z]{2}(?:-[a-z]+)+-\d$/.test(value.region)) fail('invalid_definition', `${field}.region`);
  if (!Array.isArray(value.profiles) || value.profiles.length === 0 || value.profiles.length > MAX_ITEMS) fail('invalid_definition', `${field}.profiles`);
  const names = new Set<string>();
  const profiles = value.profiles.map((profile: JsonValue, index) => {
    const row = `${field}.profiles.${index}`;
    if (!isPlainObject(profile)) fail('invalid_definition', row);
    onlyKeys(profile, ['name', 'accountId', 'roleName'], row);
    if (!isString(profile.name) || !/^[A-Za-z0-9_+=.@-]{1,128}$/.test(profile.name) || names.has(profile.name)) fail('invalid_definition', `${row}.name`);
    if (!isString(profile.accountId) || !/^\d{12}$/.test(profile.accountId)) fail('invalid_definition', `${row}.accountId`);
    if (!isString(profile.roleName) || !/^[A-Za-z0-9_+=,.@-]{1,128}$/.test(profile.roleName)) fail('invalid_definition', `${row}.roleName`);
    names.add(profile.name);
    return { name: profile.name, accountId: profile.accountId, roleName: profile.roleName };
  });
  if (!isString(value.defaultProfile) || !names.has(value.defaultProfile)) fail('invalid_definition', `${field}.defaultProfile`);
  return { startUrl, region: value.region, profiles, defaultProfile: value.defaultProfile };
}
