import { describe, expect, test } from 'bun:test';
import type { ProtectedDefinition } from './protectedMcp';
import { changeKind, definitionFromForm, fieldForSecretSlot, formFromConnection, secretsToType, type ProtectedForm } from './protectedMcpForm';
import { destinationChanged } from './protectedMcpDestination';
import { connectionViewSchema } from './protectedMcpSchemas';

const viewOf = (editable: ProtectedDefinition, secrets: Record<string, { set: boolean }> = {}) => connectionViewSchema.parse({
  id: 'pmcp_00000000000000b1', name: editable.name, revision: 3, enabled: editable.enabled, transport: editable.transport, secrets, credential: 'authorized', editable,
});

/** A Google Workspace connection as the broker answers it: a stdio worker that signs in through the service. */
const google: ProtectedDefinition = {
  name: 'example-google', enabled: true, transport: 'stdio',
  stdio: {
    command: '/usr/local/bin/workspace-mcp',
    args: ['--transport', 'stdio', '--single-user', '--tool-tier', 'core'],
    env: { WORKSPACE_MCP_CREDENTIALS_DIR: { oauth: 'workspace-mcp' }, USER_GOOGLE_EMAIL: { oauth: 'account' }, WORKSPACE_MCP_LOG_DIR: { state: 'logs' }, MCP_ENABLE_OAUTH21: 'false' },
    oauth: {
      scopes: ['openid', 'https://www.googleapis.com/auth/userinfo.email'], clientId: 'client.apps.googleusercontent.example', issuer: 'https://accounts.google.com/',
      redirectUri: 'http://localhost/', clientSecret: { secret: 'client_secret' }, authorizationParams: { access_type: 'offline', prompt: 'consent' },
    },
  },
  policy: {},
};

const edit = (change: (form: ProtectedForm) => void) => {
  const form = formFromConnection(viewOf(google));
  const saved = definitionFromForm(form).definition;
  change(form);
  return destinationChanged(saved, definitionFromForm(form).definition);
};

describe('stdio OAuth in the protected server form', () => {
  test('a migrated Google connection survives an edit unchanged', () => {
    // Given the broker's view with its client secret stored.
    const view = viewOf(google, { client_secret: { set: true } });
    // When the untouched form is serialized, then nothing changes and nothing must be typed.
    expect(definitionFromForm(formFromConnection(view))).toEqual({ definition: google, secrets: {} });
    expect(changeKind(view, formFromConnection(view))).toBe('none');
    expect(secretsToType(view, formFromConnection(view))).toEqual([]);
  });

  test('its authorization parameters and OAuth deliveries are part of the destination', () => {
    expect(edit((form) => { form.oauth.authorizationParams = [{ name: 'access_type', value: 'online' }]; })).toBe(true);
    expect(edit((form) => { form.env = form.env.filter((row) => row.kind !== 'oauthAccount'); })).toBe(true);
  });

  test('reordering its authorization parameters is not', () => {
    expect(edit((form) => { form.oauth.authorizationParams.reverse(); })).toBe(false);
  });

  test('a destination change asks for its client secret again, at its own field', () => {
    const view = viewOf(google, { client_secret: { set: true } });
    const form = formFromConnection(view);
    form.oauth.scopes.push('https://www.googleapis.com/auth/drive');
    expect(secretsToType(view, form)).toEqual(['oauth_client_secret']);
    expect(fieldForSecretSlot(form, 'client_secret')).toBe('stdio.oauth.clientSecret');
  });
});
