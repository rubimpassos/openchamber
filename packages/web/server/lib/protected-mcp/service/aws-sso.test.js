import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { awsDefinition, awsSsoFixture, tokenGrant } from '../test-support/aws-sso-fixture.js';
import { engineSession } from '../test-support/fixtures.js';
import { openStore } from './store.js';

const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

describe('AWS device authorization through the protected service', () => {
  it('keeps AWS tokens private, honors AWS expiry and offers the fallback tool before and after authorization', async () => {
    const context = await awsSsoFixture(cleanups);
    const { admin, connection, start, poll, responses, advance, calls, stateDir, now } = context;
    const missing = await admin.get(connection.id);
    expect(missing.connection).toMatchObject({ credential: 'authorization_required', awsSso: { authorized: false, expiresAt: null } });
    const checkFallback = async () => {
      const session = engineSession(context.engineSocketPath, connection.id);
      session.send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
      const { message } = await session.response(1);
      expect(JSON.stringify(message.result.tools)).toContain('authorization_required');
      await session.close();
    };
    await checkFallback();
    const started = await start();
    expect(started).toMatchObject({ type: 'aws-sso-started', userCode: 'ABCD-EFGH', expiresAt: now() + 600_000 });
    expect(started.verificationUriComplete).toMatch(/^https:/);
    expect(JSON.stringify(started)).not.toContain('synthetic-device-secret');
    responses.push({ status: 200, body: tokenGrant });
    advance(5000);
    expect(await poll(started.attempt)).toEqual({ type: 'aws-sso-attempt', status: 'done', outcome: 'authorized' });
    const signedIn = await admin.get(connection.id);
    expect(signedIn.connection).toMatchObject({ credential: 'authorized', awsSso: { authorized: true, expiresAt: now() + 60_000 } });
    const file = path.join(stateDir, 'credentials', `${connection.id}.json`);
    const persisted = await fs.readFile(file, 'utf8');
    expect(JSON.parse(persisted).awsSso.tokens).toEqual({ accessToken: tokenGrant.accessToken, expiresAt: now() + 60_000 });
    expect(persisted).not.toContain(tokenGrant.refreshToken);
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(signedIn)).not.toContain(tokenGrant.accessToken);
    expect(JSON.stringify(calls)).not.toContain('refresh');
    expect(calls.every((call) => call.url.startsWith('https://oidc.us-east-1.amazonaws.com/') && call.redirect === 'manual')).toBe(true);
    expect(calls[0].body.grantTypes).toEqual(['urn:ietf:params:oauth:grant-type:device_code']);
    advance(60_000);
    expect((await admin.get(connection.id)).connection.credential).toBe('authorization_required');
    await checkFallback();
    await context.service.close();
    const reopened = await openStore({ stateDir, now });
    cleanups.push(reopened.close);
    expect(reopened.adminView(connection.id)).toMatchObject({ credential: 'authorization_required', awsSso: { authorized: false, expiresAt: now() } });
  });

  it('caches registration until AWS client expiry and preserves a signed-in token on a policy edit', async () => {
    const context = await awsSsoFixture(cleanups);
    const first = await context.start();
    context.responses.push({ status: 200, body: tokenGrant });
    context.advance(5000);
    await context.poll(first.attempt);
    const updated = await context.admin.update(context.connection.id, 1, { ...awsDefinition, policy: { denyTools: ['delete*'] } });
    expect(updated.connection.credential).toBe('authorized');
    await context.start(updated.connection.revision);
    expect(context.calls.filter((call) => call.url.endsWith('/client/register'))).toHaveLength(1);
    context.advance(3_600_000);
    await context.start(updated.connection.revision);
    expect(context.calls.filter((call) => call.url.endsWith('/client/register'))).toHaveLength(2);
  });

  it('throttles early requests, honors pending and adds five seconds after slow_down', async () => {
    const context = await awsSsoFixture(cleanups);
    const { attempt } = await context.start();
    await context.poll(attempt);
    expect(context.tokenCalls()).toHaveLength(0);
    context.advance(5000);
    expect((await context.poll(attempt)).status).toBe('pending');
    expect(context.tokenCalls()).toHaveLength(1);
    context.responses.push({ status: 400, body: { error: 'slow_down' } });
    context.advance(5000);
    expect((await context.poll(attempt)).status).toBe('pending');
    context.advance(9999);
    await context.poll(attempt);
    expect(context.tokenCalls()).toHaveLength(2);
    context.responses.push({ status: 200, body: tokenGrant });
    context.advance(1);
    expect((await context.poll(attempt)).outcome).toBe('authorized');
    expect(context.tokenCalls()).toHaveLength(3);
  });

  it.each([
    [400, { error: 'access_denied' }, 'aws_sso_denied'],
    [400, { error: 'expired_token' }, 'aws_sso_expired'],
    [400, { error: 'invalid_client', message: 'sensitive-provider-detail' }, 'aws_sso_exchange_failed'],
    [200, { accessToken: 'malformed-token' }, 'aws_sso_exchange_failed'],
    [200, { ...tokenGrant, expiresIn: -1 }, 'aws_sso_exchange_failed'],
    [200, { ...tokenGrant, expiresIn: 1e300 }, 'aws_sso_exchange_failed'],
  ])('reports terminal AWS response %s without leaking its body', async (status, body, outcome) => {
    const context = await awsSsoFixture(cleanups);
    const { attempt } = await context.start();
    context.responses.push({ status, body });
    context.advance(5000);
    expect(await context.poll(attempt)).toEqual({ type: 'aws-sso-attempt', status: 'done', outcome });
    expect((await context.admin.get(context.connection.id)).connection.credential).toBe('authorization_required');
  });

  it('expires device codes without a token request after the AWS deadline', async () => {
    const context = await awsSsoFixture(cleanups);
    const { attempt } = await context.start();
    context.advance(600_000);
    expect((await context.poll(attempt)).outcome).toBe('aws_sso_expired');
    expect(context.tokenCalls()).toHaveLength(0);
  });

  it('keeps the attempt through transport failures and server errors until AWS answers', async () => {
    const context = await awsSsoFixture(cleanups);
    const { attempt } = await context.start();
    context.responses.push(
      () => { throw new Error('sensitive-provider-detail'); },
      () => new Response('<html>upstream unavailable</html>', { status: 503 }),
      { status: 500, body: { error: 'server_error' } },
      () => new Response('x'.repeat(65 * 1024)),
      { status: 200, body: tokenGrant },
    );
    for (let read = 0; read < 4; read += 1) {
      context.advance(5000);
      expect(await context.poll(attempt)).toEqual({ type: 'aws-sso-attempt', status: 'pending' });
    }
    context.advance(5000);
    expect(await context.poll(attempt)).toMatchObject({ status: 'done', outcome: 'authorized' });
  });

  it('claims an approval without the page reading the attempt', async () => {
    const context = await awsSsoFixture(cleanups);
    context.device.interval = 1;
    let requested;
    const tokenRequested = new Promise((resolve) => { requested = resolve; });
    context.responses.push(() => { requested(); return Response.json(tokenGrant); });
    const { attempt } = await context.start();
    context.advance(1000);
    await tokenRequested;
    expect(await context.poll(attempt)).toMatchObject({ status: 'done', outcome: 'authorized' });
    expect(context.tokenCalls()).toHaveLength(1);
  });

  it.each(['http://device.example', 'https://user:password@device.example'])('refuses an unsafe verification URL %s', async (url) => {
    const context = await awsSsoFixture(cleanups);
    context.device.verificationUriComplete = url;
    expect(await context.start()).toMatchObject({ type: 'error', code: 'aws_sso_exchange_failed' });
  });
});
