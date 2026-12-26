import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { isNumber, isPlainObject, isString } from '../../shared/guards.js';
import type { JsonValue } from '../../shared/json-values.js';
import { awsSsoRecord } from './aws-sso-storage.js';
import { ProtectedMcpError } from './contract.js';

const MAX_BYTES = 64 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;
const failure = () => new ProtectedMcpError('aws_credentials_unavailable', { status: 502 });

async function readToken(file: string) {
  const handle = await fs.open(file, 'r');
  try {
    if (!(await handle.stat()).isFile()) throw failure();
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > MAX_BYTES) throw failure();
    const value: JsonValue = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
    const { tokens } = awsSsoRecord(value);
    if (!tokens || tokens.expiresAt <= Date.now() || !isPlainObject(value) || !isString(value.endpoint)) throw failure();
    const endpoint = new URL(value.endpoint);
    const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname);
    const portal = /^portal\.sso\.[a-z]{2}(?:-[a-z]+)+-\d\.amazonaws\.com(?:\.cn)?$/.test(endpoint.hostname);
    if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/'
      || !(endpoint.protocol === 'https:' && (portal || loopback) || endpoint.protocol === 'http:' && loopback)) throw failure();
    return { accessToken: tokens.accessToken, endpoint };
  } finally {
    await handle.close();
  }
}

async function getRoleCredentials(url: URL, accessToken: string): Promise<JsonValue> {
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).get(url, {
      headers: { 'x-amz-sso_bearer_token': accessToken },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      maxHeaderSize: 16 * 1024,
      agent: false,
    }, (response) => {
      if (response.statusCode !== 200) {
        response.destroy();
        reject(failure());
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BYTES) {
          response.destroy(failure());
          return;
        }
        chunks.push(chunk);
      });
      response.once('error', () => reject(failure()));
      response.once('end', () => {
        try {
          const value: JsonValue = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          resolve(value);
        } catch (error) {
          if (error instanceof SyntaxError) reject(failure());
          else reject(error);
        }
      });
    });
    request.once('error', () => reject(failure()));
  });
}

async function main(): Promise<void> {
  const [file, accountId, roleName, extra] = process.argv.slice(2);
  if (!file || !accountId || !/^\d{12}$/.test(accountId) || !roleName || !/^[\w+=,.@-]{1,128}$/.test(roleName) || extra !== undefined) throw failure();
  const { accessToken, endpoint } = await readToken(file);
  const url = new URL('/federation/credentials', endpoint);
  url.searchParams.set('account_id', accountId);
  url.searchParams.set('role_name', roleName);
  const answer = await getRoleCredentials(url, accessToken);
  const credentials = isPlainObject(answer) ? answer.roleCredentials : undefined;
  if (!isPlainObject(credentials) || !isString(credentials.accessKeyId) || !credentials.accessKeyId
    || !isString(credentials.secretAccessKey) || !credentials.secretAccessKey
    || !isString(credentials.sessionToken) || !credentials.sessionToken
    || !isNumber(credentials.expiration) || !Number.isFinite(credentials.expiration)
    || credentials.expiration <= Date.now() || credentials.expiration > 8.64e15) throw failure();
  process.stdout.write(`${JSON.stringify({
    Version: 1,
    AccessKeyId: credentials.accessKeyId,
    SecretAccessKey: credentials.secretAccessKey,
    SessionToken: credentials.sessionToken,
    Expiration: new Date(credentials.expiration).toISOString(),
  })}\n`);
}

main().catch(() => {
  // Provider bodies, parser diagnostics and request errors can contain credentials.
  process.stderr.write('aws_credentials_unavailable\n');
  process.exitCode = 1;
});
