import type { ProtectedConnectionView, ProtectedDefinition } from './protectedMcp';
import { secretInputsOf, slotAssigner } from './protectedMcpSecrets';
export { fieldForSecretSlot, slotFor } from './protectedMcpSecrets';

/**
 * The edit form of a protected connection, and its conversion from and to the
 * broker's definition. Pure: no React, no store. Secret values live only in a
 * form held in component state; nothing here persists one.
 */

type Transport = ProtectedDefinition['transport'];
type StdioDefinition = Extract<ProtectedDefinition, { transport: 'stdio' }>;
type HttpDefinition = Extract<ProtectedDefinition, { transport: 'http' }>;
type OAuthSettings = NonNullable<HttpDefinition['http']['oauth']>;
type Policy = ProtectedDefinition['policy'];
type SecretHeader = Exclude<HttpDefinition['http']['headers'][string], string>;
type SavedDefinition = ProtectedConnectionView['editable'];

/** A value the broker keeps: which slot it is stored under, whether it is set, and what the user typed. */
type SecretInput = { slot: string | null; stored: boolean; secret: string };

/** `oauthCredentials` and `oauthAccount` hand a stdio worker its OAuth sign-in: `{ oauth: 'workspace-mcp' | 'account' }`. */
type EnvRow = SecretInput & { key: string; kind: 'text' | 'secret' | 'secretFile' | 'state' | 'oauthCredentials' | 'oauthAccount'; text: string };
type HeaderRow = SecretInput & { name: string; kind: 'text' | 'secret'; text: string; prefix: string };
type NamedValue = { name: string; value: string };

export type ProtectedForm = {
  /** Redacted baseline used only to preserve the presence of optional fields. */
  original: ProtectedDefinition | null;
  name: string;
  enabled: boolean;
  instructions: string;
  transport: Transport;
  command: { kind: 'path'; path: string } | { kind: 'package'; package: string; version: string; bin: string };
  args: { kind: 'text' | 'state'; value: string }[];
  env: EnvRow[];
  url: string;
  headers: HeaderRow[];
  oauth: { enabled: boolean; scopes: string[]; clientId: string; clientSecret: SecretInput; issuer: string; redirectUri: string; authorizationParams: NamedValue[] };
  policy: {
    allowTools: string[]; denyTools: string[]; defaultArguments: NamedValue[];
    argumentPolicy: NonNullable<Policy['argumentPolicy']>;
  };
};

/** The label, and the base of the slot name, of an OAuth client secret. */
const OAUTH_CLIENT_SECRET = 'oauth_client_secret';
const noSecret = (): SecretInput => ({ slot: null, stored: false, secret: '' });
const noOAuth = (): ProtectedForm['oauth'] => ({ enabled: false, scopes: [], clientId: '', clientSecret: noSecret(), issuer: '', redirectUri: '', authorizationParams: [] });

export const emptyProtectedForm = (name: string, transport: Transport): ProtectedForm => ({
  original: null,
  name,
  enabled: true,
  instructions: '',
  transport,
  command: { kind: 'path', path: '' },
  args: [],
  env: [],
  url: '',
  headers: [],
  oauth: noOAuth(),
  policy: { allowTools: [], denyTools: [], defaultArguments: [], argumentPolicy: [] },
});

const namedValues = (record: Readonly<Record<string, string>> | undefined): NamedValue[] => Object.entries(record ?? {}).map(([name, value]) => ({ name, value }));

const formFromDefinition = (definition: SavedDefinition, secrets: ProtectedConnectionView['secrets']): ProtectedForm => {
  const storedInput = (slot: string): SecretInput => ({ slot, stored: secrets[slot]?.set ?? false, secret: '' });
  const oauthForm = (oauth: OAuthSettings | undefined): ProtectedForm['oauth'] => (oauth ? {
    enabled: true,
    scopes: [...oauth.scopes],
    clientId: oauth.clientId ?? '',
    clientSecret: oauth.clientSecret ? storedInput(oauth.clientSecret.secret) : noSecret(),
    issuer: oauth.issuer ?? '',
    redirectUri: oauth.redirectUri ?? '',
    authorizationParams: namedValues(oauth.authorizationParams),
  } : noOAuth());
  const form = emptyProtectedForm(definition.name, definition.transport);
  form.enabled = definition.enabled;
  form.instructions = definition.instructions ?? '';
  form.policy = {
    allowTools: [...(definition.policy.allowTools ?? [])],
    denyTools: [...(definition.policy.denyTools ?? [])],
    defaultArguments: namedValues(definition.policy.defaultArguments),
    argumentPolicy: definition.policy.argumentPolicy ?? [],
  };
  if (definition.transport === 'stdio') {
    const { command, args, env, oauth } = definition.stdio;
    form.command = { ...command };
    form.args = args.map((arg) => ({ ...arg }));
    form.env = Object.entries(env).map(([key, value]): EnvRow => {
      switch (value.kind) {
        case 'text':
        case 'state':
          return { key, kind: value.kind, text: value.text, ...noSecret() };
        case 'secret':
        case 'secretFile':
          return { key, kind: value.kind, text: '', ...storedInput(value.slot) };
        case 'oauthCredentials':
        case 'oauthAccount':
          return { key, kind: value.kind, text: '', ...noSecret() };
        default: {
          const unhandled: never = value;
          return unhandled;
        }
      }
    });
    form.oauth = oauthForm(oauth);
    return form;
  }
  const { url, headers, oauth } = definition.http;
  form.url = url;
  form.headers = Object.entries(headers).map(([name, value]): HeaderRow => (value.kind === 'text'
    ? { name, kind: 'text', text: value.text, prefix: '', ...noSecret() }
    : { name, kind: 'secret', text: '', prefix: value.prefix, ...storedInput(value.slot) }));
  form.oauth = oauthForm(oauth);
  return form;
};

/** A form for an existing connection. Secret inputs start empty; `stored` says whether the broker has a value. */
export const formFromConnection = (view: ProtectedConnectionView): ProtectedForm => ({
  ...formFromDefinition(view.editable, view.secrets), original: view.rawEditable,
});

type SlotOf = (input: SecretInput, label: string) => string;

const policyOf = (policy: ProtectedForm['policy'], original: Policy | undefined): Policy => {
  const result: Policy = { ...original };
  delete result.allowTools;
  delete result.denyTools;
  delete result.defaultArguments;
  delete result.argumentPolicy;
  if (policy.allowTools.length > 0 || original?.allowTools?.length === 0) result.allowTools = [...policy.allowTools];
  if (policy.denyTools.length > 0 || original?.denyTools?.length === 0) result.denyTools = [...policy.denyTools];
  if (policy.defaultArguments.length > 0 || (original?.defaultArguments && Object.keys(original.defaultArguments).length === 0)) {
    result.defaultArguments = Object.fromEntries(policy.defaultArguments.map(({ name, value }) => [name, value]));
  }
  if (policy.argumentPolicy.length > 0 || original?.argumentPolicy?.length === 0) result.argumentPolicy = policy.argumentPolicy;
  return result;
};

const oauthDefinition = (oauth: ProtectedForm['oauth'], original: OAuthSettings | undefined, slotOf: SlotOf): OAuthSettings => {
  const { scopes, clientId, clientSecret, issuer, redirectUri, authorizationParams } = oauth;
  const result: OAuthSettings = { scopes: [...scopes] };
  if (clientId || original?.clientId === '') result.clientId = clientId;
  if (clientSecret.slot !== null || clientSecret.stored || clientSecret.secret) result.clientSecret = { secret: slotOf(clientSecret, OAUTH_CLIENT_SECRET) };
  if (issuer || original?.issuer === '') result.issuer = issuer;
  if (redirectUri || original?.redirectUri === '') result.redirectUri = redirectUri;
  if (authorizationParams.length > 0 || (original?.authorizationParams && Object.keys(original.authorizationParams).length === 0)) {
    result.authorizationParams = Object.fromEntries(authorizationParams.map(({ name, value }) => [name, value]));
  }
  return result;
};

const stdioDefinition = (form: ProtectedForm, slotOf: SlotOf): StdioDefinition => {
  const command = form.command.kind === 'path'
    ? form.command.path
    : { package: form.command.package, version: form.command.version, bin: form.command.bin };
  const env: StdioDefinition['stdio']['env'] = {};
  for (const row of form.env) {
    switch (row.kind) {
      case 'text': env[row.key] = row.text; break;
      case 'state': env[row.key] = { state: row.text }; break;
      case 'secret': env[row.key] = { secret: slotOf(row, row.key) }; break;
      case 'secretFile': env[row.key] = { secretFile: slotOf(row, row.key) }; break;
      case 'oauthCredentials': env[row.key] = { oauth: 'workspace-mcp' }; break;
      case 'oauthAccount': env[row.key] = { oauth: 'account' }; break;
      default: {
        const unhandled: never = row.kind;
        return unhandled;
      }
    }
  }
  const args = form.args.map((arg) => (arg.kind === 'text' ? arg.value : { state: arg.value }));
  const stdio: StdioDefinition['stdio'] = { command, args, env };
  if (form.oauth.enabled) stdio.oauth = oauthDefinition(form.oauth, form.original?.transport === 'stdio' ? form.original.stdio.oauth : undefined, slotOf);
  return { name: form.name, enabled: form.enabled, transport: 'stdio', stdio, policy: policyOf(form.policy, form.original?.policy) };
};

const httpDefinition = (form: ProtectedForm, slotOf: SlotOf): HttpDefinition => {
  const original = form.original?.transport === 'http' ? form.original.http : null;
  const headers: HttpDefinition['http']['headers'] = {};
  for (const row of form.headers) {
    if (row.kind === 'text') {
      headers[row.name] = row.text;
      continue;
    }
    const header: SecretHeader = { secret: slotOf(row, row.name) };
    const originalHeader = original?.headers[row.name];
    if (row.prefix || (originalHeader !== undefined && Object.keys(originalHeader).includes('prefix'))) header.prefix = row.prefix;
    headers[row.name] = header;
  }
  const http: HttpDefinition['http'] = { url: form.url, headers };
  if (form.oauth.enabled) http.oauth = oauthDefinition(form.oauth, original?.oauth, slotOf);
  return { name: form.name, enabled: form.enabled, transport: 'http', http, policy: policyOf(form.policy, form.original?.policy) };
};

/** The definition to submit, and the typed secret values by slot. Only typed, non-empty values are sent. */
export const definitionFromForm = (form: ProtectedForm) => {
  const slotOf = slotAssigner(form);
  const secrets: Record<string, string> = {};
  // New slots are handed out in form order, here first, so the definition below reuses them.
  for (const { label, input } of secretInputsOf(form)) {
    const slot = slotOf(input, label);
    if (input.secret) secrets[slot] = input.secret;
  }
  const definition: ProtectedDefinition = form.transport === 'stdio' ? stdioDefinition(form, slotOf) : httpDefinition(form, slotOf);
  if (form.instructions || form.original?.instructions === '') definition.instructions = form.instructions;
  return { definition, secrets };
};

/** A record's entries in key order, so two records that differ only in row order compare equal. */
const byKey = <T>(record: Readonly<Record<string, T>>): [string, T][] =>
  Object.entries(record).sort(([a], [b]) => (a < b ? -1 : Number(a > b)));

/** A value with its object keys sorted at every level, as the broker's canonical JSON reads it. */
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : Number(a > b))).map(([key, item]) => [key, canonical(item)]));
};

/**
 * Where a credential goes and what runs with it. This mirrors
 * `destinationFingerprint` in `packages/web/server/lib/protected-mcp/service/definitions.js`:
 * the broker forgets stored credentials when it changes, so keep both in step.
 * A stdio connection without OAuth has no `oauth` key there either.
 */
const destinationOf = (definition: ProtectedDefinition) => canonical(definition.transport === 'stdio'
  ? { transport: 'stdio', command: definition.stdio.command, args: definition.stdio.args, env: definition.stdio.env, oauth: definition.stdio.oauth }
  : { transport: 'http', url: definition.http.url, headers: definition.http.headers, oauth: definition.http.oauth ?? null });

/**
 * Whether saving `next` over `saved` changes the destination, so the broker
 * drops the stored credentials. Records, such as environment values, headers
 * and authorization parameters, compare by sorted key, so reordering rows
 * changes nothing. An explicit empty optional field remains distinct from an
 * absent one, as in the broker's fingerprint.
 */
export const destinationChanged = (saved: ProtectedDefinition, next: ProtectedDefinition): boolean =>
  JSON.stringify(destinationOf(saved)) !== JSON.stringify(destinationOf(next));

/**
 * The labels whose secret must be typed before saving: on a new destination
 * every secret of the form that has no typed value, since nothing stored
 * follows it; otherwise the ones neither stored nor typed.
 */
export const secretsToType = (savedView: ProtectedConnectionView, form: ProtectedForm): string[] => {
  const renewed = destinationChanged(savedView.rawEditable, definitionFromForm(form).definition);
  return secretInputsOf(form)
    .filter(({ input }) => !input.secret && (renewed || !input.stored))
    .map(({ label }) => label);
};

/**
 * How the form differs from the saved connection: a destination change waits
 * for an explicit Save; anything else (enabled, tool policy, name) autosaves.
 */
export const changeKind = (savedView: ProtectedConnectionView, form: ProtectedForm): 'none' | 'autosave' | 'destination' => {
  const saved = savedView.rawEditable;
  const next = definitionFromForm(form).definition;
  if (destinationChanged(saved, next)) return 'destination';
  const rest = (definition: ProtectedDefinition) => JSON.stringify({
    name: definition.name,
    enabled: definition.enabled,
    instructions: definition.instructions ?? '',
    allowTools: definition.policy.allowTools ?? [],
    denyTools: definition.policy.denyTools ?? [],
    defaultArguments: byKey(definition.policy.defaultArguments ?? {}),
    argumentPolicy: definition.policy.argumentPolicy ?? [],
  });
  return rest(saved) === rest(next) ? 'none' : 'autosave';
};
