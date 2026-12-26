import { afterEach, expect, it } from 'vitest';
import { awsDefinition, awsSsoFixture, tokenGrant } from '../test-support/aws-sso-fixture.js';

const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

it.each(['revoke', 'destination', 'policy', 'remove', 'new-login'])('refuses a token arriving after %s', async (change) => {
  const context = await awsSsoFixture(cleanups);
  const { attempt } = await context.start();
  let release;
  let requested;
  const waiting = new Promise((resolve) => { requested = resolve; });
  context.responses.push(() => new Promise((resolve) => {
    release = () => resolve(Response.json(tokenGrant));
    requested();
  }));
  context.advance(5000);
  const answer = context.poll(attempt);
  await waiting;
  switch (change) {
    case 'revoke':
      await context.admin.apply({ kind: 'revoke-credentials', id: context.connection.id, expectedRevision: 1 });
      break;
    case 'destination':
      await context.admin.update(context.connection.id, 1, {
        ...awsDefinition, stdio: { ...awsDefinition.stdio, awsSso: { ...awsDefinition.stdio.awsSso, region: 'eu-west-1' } },
      });
      break;
    case 'policy':
      await context.admin.update(context.connection.id, 1, { ...awsDefinition, policy: { denyTools: ['delete*'] } });
      break;
    case 'remove':
      await context.admin.apply({ kind: 'remove', id: context.connection.id, expectedRevision: 1 });
      break;
    case 'new-login':
      await context.start();
      break;
    default: throw new Error('unexpected change');
  }
  release();
  expect(await answer).toMatchObject({ status: 'done', outcome: 'aws_sso_connection_changed' });
  const { connections } = await context.admin.list();
  expect(connections.every((connection) => connection.credential !== 'authorized')).toBe(true);
});

it('keeps an approved attempt when a second sign-in fails before AWS answers it', async () => {
  const context = await awsSsoFixture(cleanups);
  const { attempt } = await context.start();
  context.device.verificationUriComplete = 'http://device.example';
  expect(await context.start()).toMatchObject({ type: 'error', code: 'aws_sso_exchange_failed' });
  context.responses.push({ status: 200, body: tokenGrant });
  context.advance(5000);
  expect(await context.poll(attempt)).toMatchObject({ status: 'done', outcome: 'authorized' });
});

it('coalesces simultaneous polling and stores one successful token', async () => {
  const context = await awsSsoFixture(cleanups);
  const { attempt } = await context.start();
  context.responses.push({ status: 200, body: tokenGrant });
  context.advance(5000);
  const answers = await Promise.all([context.poll(attempt), context.poll(attempt)]);
  expect(answers).toEqual([
    { type: 'aws-sso-attempt', status: 'done', outcome: 'authorized' },
    { type: 'aws-sso-attempt', status: 'done', outcome: 'authorized' },
  ]);
  expect(context.tokenCalls()).toHaveLength(1);
});

it('discards a token when the device authorization expires during the exchange', async () => {
  const context = await awsSsoFixture(cleanups);
  const { attempt } = await context.start();
  context.advance(5000);
  context.responses.push(() => {
    context.advance(600_000);
    return Response.json(tokenGrant);
  });
  expect(await context.poll(attempt)).toMatchObject({ status: 'done', outcome: 'aws_sso_expired' });
  expect((await context.admin.get(context.connection.id)).connection.credential).toBe('authorization_required');
});
