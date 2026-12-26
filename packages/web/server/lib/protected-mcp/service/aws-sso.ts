import { randomBytes } from 'node:crypto';
import { isString } from '../../shared/guards.js';
import { createAwsSsoApi } from './aws-sso-api.js';
import { awsSsoRecord, positiveNumber } from './aws-sso-storage.js';
import type { AwsSsoClient } from './aws-sso-storage.js';
import { ProtectedMcpError } from './contract.js';
import type { ConnectionId } from './contract.js';
import type { StoredDefinition } from './definition-types.js';
import { destinationFingerprint } from './definitions.js';
import type { openStore } from './store.js';

type Store = Pick<Awaited<ReturnType<typeof openStore>>, 'get' | 'credentialsFor' | 'updateAwsSso'>;
type AwsSsoOutcome = 'authorized' | 'aws_sso_expired' | 'aws_sso_denied' | 'aws_sso_connection_changed' | 'aws_sso_exchange_failed';
type Answer = { readonly status: 'pending' | 'unknown' } | { readonly status: 'done'; readonly outcome: AwsSsoOutcome };
type Started = { readonly attempt: string; readonly verificationUriComplete: string; readonly userCode: string; readonly expiresAt: number };
type Pending = {
  readonly status: 'pending'; readonly definition: StoredDefinition; readonly generation: number;
  readonly client: AwsSsoClient; readonly deviceCode: string; readonly region: string; readonly expiresAt: number;
  interval: number; nextPoll: number;
};
type Finished = { readonly status: 'done'; readonly outcome: AwsSsoOutcome; readonly expiresAt: number };
type StartInput = { readonly id: ConnectionId; readonly expectedRevision: number };

export function createAwsSso({ store, fetchImpl = fetch, now = Date.now }: {
  readonly store: Store; readonly fetchImpl?: typeof fetch; readonly now?: () => number;
}) {
  const api = createAwsSsoApi(fetchImpl);
  const attempts = new Map<string, Pending | Finished>();
  const polling = new Map<string, Promise<Answer>>();
  const starting = new Map<ConnectionId, Promise<Started>>();
  const finish = (attempt: string, outcome: AwsSsoOutcome): Answer => {
    attempts.set(attempt, { status: 'done', outcome, expiresAt: now() + 600_000 });
    return { status: 'done', outcome };
  };
  const prune = () => {
    for (const [id, entry] of attempts) {
      if (entry.expiresAt > now()) continue;
      if (entry.status === 'pending') finish(id, 'aws_sso_expired');
      else attempts.delete(id);
    }
  };
  const current = (entry: Pending) => {
    const latest = store.get(entry.definition.id);
    return latest && latest.revision === entry.definition.revision
      && destinationFingerprint(latest) === destinationFingerprint(entry.definition)
      && awsSsoRecord(store.credentialsFor(latest)?.awsSso).generation === entry.generation;
  };
  const start = async ({ id, expectedRevision }: StartInput): Promise<Started> => {
    const definition = store.get(id);
    if (!definition) throw new ProtectedMcpError('connection_not_found', { status: 404 });
    if (definition.revision !== expectedRevision) throw new ProtectedMcpError('revision_conflict', { status: 409 });
    if (definition.transport !== 'stdio' || !definition.stdio.awsSso) throw new ProtectedMcpError('aws_sso_not_configured');
    prune();
    if (attempts.size + starting.size >= 64) throw new ProtectedMcpError('too_many_requests', { status: 429 });
    // Registration and device authorization run before the generation moves, so a
    // failed second start leaves an attempt the user already approved intact.
    const previous = awsSsoRecord(store.credentialsFor(definition)?.awsSso);
    const { region, startUrl } = definition.stdio.awsSso;
    const client = previous.client && previous.client.clientSecretExpiresAt * 1000 > now()
      ? previous.client : await api.register(region);
    if (client.clientSecretExpiresAt * 1000 <= now()) throw new ProtectedMcpError('aws_sso_exchange_failed', { status: 502 });
    const requestedAt = now();
    const device = await api.device(region, client, startUrl);
    const expiresAt = requestedAt + device.expiresIn * 1000;
    if (!Number.isSafeInteger(expiresAt)) throw new ProtectedMcpError('aws_sso_exchange_failed', { status: 502 });
    if (expiresAt <= now()) throw new ProtectedMcpError('aws_sso_expired', { status: 409 });
    const generation = previous.generation + 1;
    const saved = await store.updateAwsSso(definition, (record) => ({ ...record, client, generation }), { generation: previous.generation });
    if (!saved) throw new ProtectedMcpError('aws_sso_connection_changed', { status: 409 });
    for (const [key, older] of attempts) {
      if (older.status === 'pending' && older.definition.id === id) finish(key, 'aws_sso_connection_changed');
    }
    const attempt = randomBytes(16).toString('base64url');
    const interval = device.interval * 1000;
    attempts.set(attempt, {
      status: 'pending', definition, generation, client, deviceCode: device.deviceCode, region, expiresAt,
      interval, nextPoll: now() + interval,
    });
    schedule(attempt, interval);
    return { attempt, verificationUriComplete: device.verificationUriComplete, userCode: device.userCode, expiresAt };
  };
  const later = (entry: Pending, extra = 0): Answer => {
    entry.interval += extra;
    entry.nextPoll = now() + entry.interval;
    return { status: 'pending' };
  };
  const poll = async (attempt: string, entry: Pending): Promise<Answer> => {
    const requestedAt = now();
    let answer;
    // A dropped connection, a timeout or an unreadable body may be followed by
    // the approval a second later: only AWS's own verdicts end the attempt.
    try { answer = await api.token(entry.region, entry.client, entry.deviceCode); }
    catch { return entry.expiresAt <= now() ? finish(attempt, 'aws_sso_expired') : later(entry); }
    const { status, body } = answer;
    if (!current(entry)) return finish(attempt, 'aws_sso_connection_changed');
    if (entry.expiresAt <= now()) return finish(attempt, 'aws_sso_expired');
    if (status === 200) {
      if (!isString(body.accessToken) || !body.accessToken || !positiveNumber(body.expiresIn)
        || (body.tokenType !== undefined && (!isString(body.tokenType) || body.tokenType.toLowerCase() !== 'bearer'))) {
        return finish(attempt, 'aws_sso_exchange_failed');
      }
      const tokens = { accessToken: body.accessToken, expiresAt: requestedAt + body.expiresIn * 1000 };
      if (!Number.isSafeInteger(tokens.expiresAt)) return finish(attempt, 'aws_sso_exchange_failed');
      if (tokens.expiresAt <= now()) return finish(attempt, 'aws_sso_expired');
      const saved = await store.updateAwsSso(entry.definition, (record) => ({ ...record, tokens, generation: entry.generation + 1 }), { generation: entry.generation, restart: true });
      return finish(attempt, saved ? 'authorized' : 'aws_sso_connection_changed');
    }
    if (status >= 500) return later(entry);
    switch (body.error) {
      case 'authorization_pending': return later(entry);
      case 'slow_down': return later(entry, 5000);
      case 'access_denied': return finish(attempt, 'aws_sso_denied');
      case 'expired_token': return finish(attempt, 'aws_sso_expired');
      default: return finish(attempt, 'aws_sso_exchange_failed');
    }
  };
  const pollDue = (attempt: string): Promise<Answer> => {
    prune();
    const entry = attempts.get(attempt);
    if (!entry) return Promise.resolve({ status: 'unknown' });
    if (entry.status === 'done') return Promise.resolve({ status: 'done', outcome: entry.outcome });
    if (!current(entry)) return Promise.resolve(finish(attempt, 'aws_sso_connection_changed'));
    const running = polling.get(attempt);
    if (running) return running;
    if (entry.nextPoll > now()) return Promise.resolve({ status: 'pending' });
    const work = poll(attempt, entry).finally(() => polling.delete(attempt));
    polling.set(attempt, work);
    return work;
  };
  // The service claims an approval itself, so leaving or reloading Settings
  // while the code is approved on a phone does not lose the sign-in.
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let closed = false;
  function schedule(attempt: string, delay: number) {
    if (closed) return;
    const timer = setTimeout(() => {
      timers.delete(attempt);
      void pollDue(attempt).then((answer) => {
        const entry = attempts.get(attempt);
        if (answer.status === 'pending' && entry?.status === 'pending') schedule(attempt, Math.max(1000, entry.nextPoll - now()));
      });
    }, delay);
    timer.unref();
    timers.set(attempt, timer);
  }
  return {
    start(input: StartInput) {
      const running = starting.get(input.id);
      if (running) return running;
      const work = start(input).finally(() => starting.delete(input.id));
      starting.set(input.id, work);
      return work;
    },
    attempt: pollDue,
    async close() {
      closed = true;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      await Promise.allSettled([...polling.values(), ...starting.values()]);
    },
  };
}
