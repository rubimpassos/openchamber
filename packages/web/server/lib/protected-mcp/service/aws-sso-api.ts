import { isPlainObject, isString } from '../../shared/guards.js';
import type { JsonObject, JsonValue } from '../../shared/json-values.js';
import type { AwsSsoClient } from './aws-sso-storage.js';
import { positiveNumber } from './aws-sso-storage.js';
import { ProtectedMcpError } from './contract.js';

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const failure = () => new ProtectedMcpError('aws_sso_exchange_failed', { status: 502 });
const nonempty = (value: JsonValue | undefined): value is string => isString(value) && value.length > 0;

export function createAwsSsoApi(fetchImpl: typeof fetch) {
  const request = async (region: string, route: string, input: JsonObject) => {
    const suffix = region.startsWith('cn-') ? 'amazonaws.com.cn' : 'amazonaws.com';
    try {
      const response = await fetchImpl(`https://oidc.${region}.${suffix}${route}`, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15_000),
        headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(input),
      });
      if (!response.body) throw failure();
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 64 * 1024) { await reader.cancel(); throw failure(); }
        chunks.push(value);
      }
      const body: JsonValue = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!isPlainObject(body)) throw failure();
      return { status: response.status, body };
    } catch { throw failure(); }
  };
  return {
    async register(region: string): Promise<AwsSsoClient> {
      const { status, body } = await request(region, '/client/register', {
        clientName: 'OpenChamber protected MCP', clientType: 'public',
        grantTypes: [DEVICE_GRANT], scopes: ['sso:account:access'],
      });
      if (status !== 200 || !nonempty(body.clientId) || !nonempty(body.clientSecret) || !positiveNumber(body.clientSecretExpiresAt)
        || !Number.isSafeInteger(body.clientSecretExpiresAt * 1000)) throw failure();
      return { clientId: body.clientId, clientSecret: body.clientSecret, clientSecretExpiresAt: body.clientSecretExpiresAt };
    },
    async device(region: string, client: AwsSsoClient, startUrl: string) {
      const { status, body } = await request(region, '/device_authorization', { clientId: client.clientId, clientSecret: client.clientSecret, startUrl });
      if (status !== 200 || !nonempty(body.deviceCode) || !nonempty(body.userCode) || !nonempty(body.verificationUriComplete)
        || !positiveNumber(body.expiresIn) || (body.interval !== undefined && !positiveNumber(body.interval))) throw failure();
      let url: URL;
      try { url = new URL(body.verificationUriComplete); } catch { throw failure(); }
      if (url.protocol !== 'https:' || url.username || url.password) throw failure();
      return { deviceCode: body.deviceCode, userCode: body.userCode, verificationUriComplete: url.href, expiresIn: body.expiresIn, interval: body.interval ?? 5 };
    },
    token: (region: string, client: AwsSsoClient, deviceCode: string) => request(region, '/token', {
      clientId: client.clientId, clientSecret: client.clientSecret, deviceCode, grantType: DEVICE_GRANT,
    }),
  };
}
