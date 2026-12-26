import { adminRequest, createAdminSocketClient } from './admin-socket-client.js';
import { startService } from './fixtures.js';

export const awsDefinition = {
  name: 'aws', transport: 'stdio',
  stdio: {
    command: '/usr/local/bin/mcp-proxy-for-aws-cli',
    awsSso: {
      startUrl: 'https://example.awsapps.com/start', region: 'us-east-1',
      profiles: [{ name: 'read', accountId: '123456789012', roleName: 'ReadOnly' }], defaultProfile: 'read',
    },
  },
};
export const tokenGrant = { accessToken: 'synthetic-aws-access', expiresIn: 60, tokenType: 'Bearer', refreshToken: 'must-never-persist' };

export async function awsSsoFixture(cleanups) {
  let clock = 1_000_000;
  const calls = [];
  const responses = [];
  const device = {
    deviceCode: 'synthetic-device-secret', userCode: 'ABCD-EFGH',
    verificationUriComplete: 'https://device.sso.us-east-1.amazonaws.com/?user_code=ABCD-EFGH', expiresIn: 600, interval: 5,
  };
  const fetchImpl = async (url, init) => {
    calls.push({ url, ...init, body: JSON.parse(init.body) });
    switch (new URL(url).pathname) {
      case '/client/register':
        return Response.json({ clientId: 'synthetic-client', clientSecret: 'synthetic-client-secret', clientSecretExpiresAt: clock / 1000 + 3600 });
      case '/device_authorization': return Response.json(device);
      case '/token': {
        const answer = responses.shift() ?? { status: 400, body: { error: 'authorization_pending' } };
        if (answer instanceof Function) return answer();
        return Response.json(answer.body, { status: answer.status });
      }
      default: throw new Error('unexpected AWS endpoint');
    }
  };
  const fixture = await startService({ now: () => clock, fetchImpl });
  cleanups.push(fixture.close);
  const admin = createAdminSocketClient(fixture.adminSocketPath);
  const { connection } = await admin.create(awsDefinition);
  const start = (revision = connection.revision) => adminRequest(fixture.adminSocketPath, { type: 'aws-sso-start', id: connection.id, expectedRevision: revision });
  const poll = (attempt) => adminRequest(fixture.adminSocketPath, { type: 'aws-sso-attempt', attempt });
  return {
    ...fixture, admin, connection, start, poll, calls, responses, device,
    now: () => clock, advance: (ms) => { clock += ms; },
    tokenCalls: () => calls.filter((call) => new URL(call.url).pathname === '/token'),
  };
}
