import { describe, expect, it } from 'vitest';
import { destinationFingerprint, parseDefinition } from './definitions.js';

const awsSso = {
  startUrl: 'https://example.awsapps.com/start',
  region: 'us-east-1',
  profiles: [{ name: 'read', accountId: '123456789012', roleName: 'ReadOnly' }],
  defaultProfile: 'read',
};
const definition = (sso) => ({
  name: 'aws', transport: 'stdio', stdio: { command: '/usr/local/bin/mcp-proxy-for-aws-cli', awsSso: sso },
});

describe('AWS SSO definition boundary', () => {
  it('round-trips the configured profiles', () => {
    expect(parseDefinition(definition(awsSso)).stdio.awsSso).toEqual(awsSso);
  });

  it.each([
    { startUrl: 'http://localhost/start' }, { startUrl: 'https://user:pass@example.com/start' },
    { region: 'us-east-1/../../' }, { region: 1 }, { defaultProfile: 'absent' },
    { profiles: [] }, { profiles: [awsSso.profiles[0], awsSso.profiles[0]] },
    { profiles: [{ ...awsSso.profiles[0], accountId: '123' }] },
    { profiles: [{ ...awsSso.profiles[0], accountId: 123456789012 }] },
    { profiles: [{ ...awsSso.profiles[0], name: 'read\n[default]' }] },
    { profiles: [{ ...awsSso.profiles[0], roleName: 'ReadOnly\ninjected=true' }] },
    { endpoint: 'https://other.example' },
  ])('refuses malformed or injectable AWS configuration %j', (change) => {
    expect(() => parseDefinition(definition({ ...awsSso, ...change }))).toThrow(expect.objectContaining({ name: 'ProtectedMcpError' }));
  });

  it('refuses two managed sign-in methods on the same connection', () => {
    const aws = definition(awsSso);
    const oauth = { issuer: 'https://login.example.com' };
    expect(() => parseDefinition({ ...aws, stdio: { ...aws.stdio, oauth, env: { ACCOUNT: { oauth: 'account' } } } }))
      .toThrow(expect.objectContaining({ code: 'conflicting_authorization' }));
  });

  it('names the profile row that failed', () => {
    const profiles = [awsSso.profiles[0], { name: 'write', accountId: '42', roleName: 'Write' }];
    expect(() => parseDefinition(definition({ ...awsSso, profiles }))).toThrow('stdio.awsSso.profiles.1.accountId');
  });

  it.each([
    { startUrl: 'https://other.awsapps.com/start' }, { region: 'eu-west-1' },
    { profiles: [{ ...awsSso.profiles[0], accountId: '999999999999' }] },
    { profiles: [{ ...awsSso.profiles[0], roleName: 'AdministratorAccess' }] },
    { profiles: [...awsSso.profiles, { name: 'write', accountId: '123456789012', roleName: 'Write' }], defaultProfile: 'write' },
  ])('binds stored credentials to AWS destination changes %j', (change) => {
    const original = destinationFingerprint(parseDefinition(definition(awsSso)));
    expect(destinationFingerprint(parseDefinition(definition({ ...awsSso, ...change })))).not.toBe(original);
  });
});
