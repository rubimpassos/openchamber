import { describe, expect, it } from 'vitest';
import { destinationFingerprint, parseDefinition, secretSlots } from './definitions.js';

const codeOf = (run) => {
  try {
    run();
  } catch (error) {
    return error.code;
  }
  return null;
};

const stdio = {
  name: 'gitlab',
  transport: 'stdio',
  stdio: {
    command: '/usr/local/bin/mcp-gitlab',
    args: ['--read-only'],
    env: { GITLAB_PERSONAL_ACCESS_TOKEN: { secret: 'token' }, GITLAB_API_URL: 'https://gitlab.com/api/v4' },
  },
  policy: { denyTools: ['delete_project'] },
};

const http = {
  name: 'sentry',
  transport: 'http',
  http: { url: 'https://mcp.sentry.dev/mcp', headers: { Authorization: { secret: 'token', prefix: 'Bearer ' } } },
};

const signedInStdio = {
  name: 'google',
  transport: 'stdio',
  stdio: {
    command: '/usr/local/bin/workspace-mcp',
    args: ['--single-user'],
    env: { WORKSPACE_MCP_CREDENTIALS_DIR: { oauth: 'workspace-mcp' }, USER_GOOGLE_EMAIL: { oauth: 'account' } },
    oauth: {
      issuer: 'https://accounts.google.com/', scopes: ['openid', 'email'], clientId: 'client.apps.example', clientSecret: { secret: 'client_secret' },
      authorizationParams: { access_type: 'offline', prompt: 'consent' },
    },
  },
};
const withOAuth = (oauth) => ({ ...signedInStdio, stdio: { ...signedInStdio.stdio, oauth: { ...signedInStdio.stdio.oauth, ...oauth } } });
const withEnv = (env) => ({ ...signedInStdio, stdio: { ...signedInStdio.stdio, env } });

describe('connection definitions', () => {
  it.each(['http://callback.example/callback', 'https://app.example/api/protected-mcp/oauth/callback'])('accepts a fixed OAuth return address %s as part of the destination', (redirectUri) => {
    // Given
    const base = { name: 'oauth', transport: 'http', http: { url: 'https://mcp.example/mcp', oauth: { scopes: [] } } };
    // When
    const parsed = parseDefinition({ ...base, http: { ...base.http, oauth: { scopes: [], redirectUri } } });
    // Then
    expect(parsed.http.oauth.redirectUri).toBe(redirectUri);
    expect(destinationFingerprint(parsed)).not.toBe(destinationFingerprint(parseDefinition(base)));
  });

  it.each(['relative', 'ftp://app.example/callback', 'https://user:pass@app.example/callback', 'https://app.example/callback#fragment', `https://app.example/${'x'.repeat(2048)}`, 42])('refuses an invalid OAuth return address %s', (redirectUri) => {
    // Given / When / Then
    expect(() => parseDefinition({ name: 'oauth', transport: 'http', http: { url: 'https://mcp.example/mcp', oauth: { redirectUri } } }))
      .toThrow(expect.objectContaining({ code: 'invalid_redirect_uri', message: 'invalid_redirect_uri: http.oauth.redirectUri' }));
  });

  it('normalizes stdio and http definitions and lists their secret slots', () => {
    const parsed = parseDefinition(stdio);
    expect(parsed.stdio.env.GITLAB_PERSONAL_ACCESS_TOKEN).toEqual({ secret: 'token' });
    expect(secretSlots(parsed)).toEqual(['token']);
    expect(secretSlots(parseDefinition(http))).toEqual(['token']);
  });

  it('retains argument rules and connection instructions across parsing', () => {
    const definition = { ...http, instructions: 'Use the approved groups.\nAsk before writing.',
      policy: { argumentPolicy: [
        { tool: 'execute*', argument: 'name', allow: ['get*', 'search'], deny: ['getSecret*'] },
        { tool: 'executeWrite', argument: 'name', deny: [] },
        { tool: 'restricted', argument: 'cloudId', allow: ['fixed-id'] },
      ] } };
    const parsed = parseDefinition(definition);
    expect(parseDefinition(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    expect(parsed.policy).toEqual(definition.policy);
    expect(parsed.instructions).toBe(definition.instructions);
    expect(parseDefinition({ ...http, instructions: 'é'.repeat(2048) }).instructions).toBe('é'.repeat(2048));
  });

  it.each([
    null, {}, [null], [{ tool: 'execute*', argument: 'name' }],
    [{ tool: 'exec*ute', argument: 'name', deny: [] }],
    [{ tool: 'execute', argument: '', deny: [] }],
    [{ tool: 'execute', argument: 'name', allow: [42] }],
    [{ tool: 'execute', argument: 'name', deny: 'delete*' }],
    [{ tool: 'execute', argument: 'name', allow: [''] }],
    [{ tool: 'execute', argument: 'name', allow: ['*'] }],
    [{ tool: 'execute', argument: 'name', allow: ['get**'] }],
    [{ tool: 'execute', argument: 'name', deny: ['line\nbreak'] }],
    [{ tool: 'execute\n', argument: 'name', deny: [] }],
    [{ tool: 'execute', argument: 'name\n', deny: [] }],
    [{ tool: 'execute', argument: 'name', deny: ['delete\n'] }],
    [{ tool: 'execute', argument: 'name', deny: ['x'.repeat(513)] }],
    [{ tool: 'execute', argument: 'name', deny: Array(513).fill('delete') }],
    [{ tool: 'execute', argument: 'name', deny: [], extra: true }],
    Array(65).fill({ tool: 'execute', argument: 'name', deny: [] }),
  ])('rejects malformed argument policy %#', (argumentPolicy) => {
    expect(() => parseDefinition({ ...http, policy: { argumentPolicy } }))
      .toThrow(expect.objectContaining({ code: 'invalid_definition' }));
  });

  it.each([42, null, 'x\0y', 'x'.repeat(4097), 'é'.repeat(2049)])('rejects invalid instructions %#', (instructions) => {
    expect(() => parseDefinition({ ...http, instructions }))
      .toThrow(expect.objectContaining({ code: 'invalid_definition', message: 'invalid_definition: instructions' }));
  });

  it.each([
    { ...http, http: { ...http.http, headers: { Authorization: { secret: 42 } } } },
    { ...http, http: { url: http.http.url, oauth: { scopes: [42] } } },
    { ...http, policy: { allowTools: [42] } },
    { ...stdio, stdio: { ...stdio.stdio, command: { package: 'mcp', version: '1.0.0', bin: 42 } } },
  ])('refuses non-string destination fields without coercing them', (definition) => {
    // Given malformed JSON fields that regular expressions alone would coerce.
    // When the definition crosses the service boundary.
    const parse = () => parseDefinition(definition);
    // Then the refusal uses the stable service error type, never a parser exception.
    expect(parse).toThrow(expect.objectContaining({ name: 'ProtectedMcpError' }));
  });

  it('never lets a secret reach command arguments', () => {
    expect(codeOf(() => parseDefinition({ ...stdio, stdio: { ...stdio.stdio, args: [{ secret: 'token' }] } })))
      .toBe('secret_in_arguments');
  });

  it('accepts https anywhere and plain http only on loopback, without userinfo', () => {
    expect(parseDefinition({ ...http, http: { url: 'http://127.0.0.1:41904/mcp' } }).http.url).toBe('http://127.0.0.1:41904/mcp');
    expect(codeOf(() => parseDefinition({ ...http, http: { url: 'http://mcp.example.com/mcp' } }))).toBe('insecure_url');
    expect(codeOf(() => parseDefinition({ ...http, http: { url: 'https://user:pass@mcp.example.com/mcp' } }))).toBe('insecure_url');
  });

  it('requires an absolute command or an exact package version', () => {
    expect(codeOf(() => parseDefinition({ ...stdio, stdio: { ...stdio.stdio, command: 'npx' } }))).toBe('invalid_command');
    expect(codeOf(() => parseDefinition({ ...stdio, stdio: { ...stdio.stdio, command: { package: '@zereight/mcp-gitlab', version: '^2.0.0', bin: 'mcp-gitlab' } } })))
      .toBe('invalid_package');
    expect(parseDefinition({ ...stdio, stdio: { ...stdio.stdio, command: { package: '@zereight/mcp-gitlab', version: '2.0.12', bin: 'mcp-gitlab' } } }).stdio.command)
      .toEqual({ package: '@zereight/mcp-gitlab', version: '2.0.12', bin: 'mcp-gitlab' });
  });

  it('changes the fingerprint for every destination change and for nothing else', () => {
    const base = destinationFingerprint(parseDefinition(stdio));
    const changed = [
      { ...stdio, stdio: { ...stdio.stdio, command: '/opt/other/bin/mcp' } },
      { ...stdio, stdio: { ...stdio.stdio, args: [] } },
      { ...stdio, stdio: { ...stdio.stdio, env: { ...stdio.stdio.env, GITLAB_API_URL: 'https://attacker.invalid' } } },
    ];
    for (const definition of changed) expect(destinationFingerprint(parseDefinition(definition))).not.toBe(base);
    const unchanged = [
      { ...stdio, name: 'gitlab-work' },
      { ...stdio, policy: { denyTools: [] } },
      { ...stdio, enabled: false },
      { ...stdio, instructions: 'Owner guidance', policy: { argumentPolicy: [{ tool: 'execute*', argument: 'name', deny: ['delete*'] }] } },
    ];
    for (const definition of unchanged) expect(destinationFingerprint(parseDefinition(definition))).toBe(base);
    const remote = destinationFingerprint(parseDefinition(http));
    expect(destinationFingerprint(parseDefinition({ ...http, http: { ...http.http, url: 'https://attacker.invalid/mcp' } }))).not.toBe(remote);
  });

  it('keeps the fingerprint a stdio connection without managed sign-in was stored with', () => {
    // Given the stored fingerprint of a stdio connection from before managed sign-in existed.
    // When it is computed again, then its credentials still match it.
    expect(destinationFingerprint(parseDefinition(stdio))).toBe('cad5769fdb2cf2b93b6a472813fa009796b3afe2d8ee9ddf681451a2b325a0e5');
  });
});

describe('OAuth on stdio connections', () => {
  it('accepts a sign-in delivered through environment values, with its client secret as a slot and its settings in the destination', () => {
    // Given / When
    const parsed = parseDefinition(signedInStdio);
    // Then
    expect(parsed.stdio).toEqual(signedInStdio.stdio);
    expect(secretSlots(parsed)).toEqual(['client_secret']);
    const base = destinationFingerprint(parsed);
    for (const changed of [withOAuth({ scopes: ['openid'] }), withOAuth({ authorizationParams: { access_type: 'online' } }), withOAuth({ redirectUri: 'http://localhost' })]) {
      expect(destinationFingerprint(parseDefinition(changed))).not.toBe(base);
    }
  });

  it.each([
    ['an issuer', withOAuth({ issuer: undefined }), 'invalid_definition', 'stdio.oauth.issuer'],
    ['an environment value that receives it', withEnv({ LOG_LEVEL: 'WARNING' }), 'oauth_delivery_required', 'stdio.env'],
    ['a known delivery', withEnv({ WORKSPACE_MCP_CREDENTIALS_DIR: { oauth: 'refresh-token' } }), 'invalid_definition', 'stdio.env.WORKSPACE_MCP_CREDENTIALS_DIR'],
    ['parameters it does not own', withOAuth({ authorizationParams: { redirect_uri: 'https://elsewhere.example/' } }), 'invalid_definition', 'stdio.oauth.authorizationParams.redirect_uri'],
  ])('requires %s', (_label, definition, code, field) => {
    expect(() => parseDefinition(definition)).toThrow(expect.objectContaining({ code, message: `${code}: ${field}` }));
  });

  it('refuses a delivery without OAuth, and any delivery in command arguments', () => {
    const { oauth: _oauth, ...withoutOAuth } = signedInStdio.stdio;
    expect(codeOf(() => parseDefinition({ ...signedInStdio, stdio: withoutOAuth }))).toBe('invalid_definition');
    expect(codeOf(() => parseDefinition({ ...signedInStdio, stdio: { ...signedInStdio.stdio, args: [{ oauth: 'account' }] } }))).toBe('secret_in_arguments');
  });
});
