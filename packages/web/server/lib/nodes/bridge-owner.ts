import { randomUUID } from 'node:crypto';

import { readBoundedBody } from '../agent-server/agent-upstream.js';
import type { AgentUpstream } from '../agent-server/agent-upstream.js';
import { BRIDGE_ANSWER_BYTES, BRIDGE_HOLD_MS, MACHINE_BRIDGE_ROUTE, bridgePageSchema } from './bridge-contract.js';
import type { BridgeHolder, BridgeLive, BridgeState, BridgeStatus, BridgeWork } from './bridge-contract.js';
import { bridgeActionOf, bridgePermission } from './bridge-permissions.js';
import type { Delegations } from './delegations.js';
import { NodeError, failureCode, failureMessage, shortText } from './errors.js';
import type { NodeLiveStatus, NodesHost } from './host.js';
import { readAnswerText } from './transport.js';

const POLL_TIMEOUT_MS = BRIDGE_HOLD_MS + 10_000;
const CALL_TIMEOUT_MS = 15_000;
/** Far above what agents ask at once: past it the front door stops asking for more, and the agent server refuses the rest. */
const MAX_IN_FLIGHT = 256;
const FIRST_RETRY_MS = 1_000;
const LAST_RETRY_MS = 30_000;
const LAST_POST_RETRY_MS = 8_000;

/** The agent server is not told why a route failed: the reason may name the machine's address. */
const FAILURE_TEXT: Readonly<Record<string, string>> = {
  node_unreachable: 'The machine could not be reached or did not answer in time',
  node_refused: 'The machine no longer accepts this OpenChamber. The person can add it again in Settings > Machines.',
  server_mismatch: 'Another OpenChamber answered in place of this machine',
  https_required: 'This machine can be reached only over https',
  relay_not_allowed: 'This machine is reached only through a relay the administrator does not allow',
  node_answer_too_large: 'The machine sent a larger answer than this hub reads',
};

/** A refusal of the front door itself, whose text is written for the agent. */
class BridgeRefusal extends NodeError {}

class AgentStatusError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`the agent server answered ${status}`);
    this.status = status;
  }
}

const waitFor = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  const done = () => {
    clearTimeout(timer);
    signal.removeEventListener('abort', done);
    resolve();
  };
  const timer = setTimeout(done, ms);
  timer.unref?.();
  signal.addEventListener('abort', done, { once: true });
});

/**
 * The front door's side of the machines agents use: it polls the agent server for requests, sends the ones agent work
 * may make with the hub's token, and follows the agent's delegation records so machine sessions nest under their parents.
 */
export function createOwnerMachineBridge({ upstream, host, hubId, askStatus, holderOf, findHolder, delegations, reread, wait = waitFor, logger = console }: {
  upstream: Pick<AgentUpstream, 'request'>;
  host: Pick<NodesHost, 'known' | 'liveOf' | 'request' | 'want'>;
  hubId: () => Promise<string | null>;
  askStatus: (nodeId: string, timeoutMs: number) => Promise<NodeLiveStatus | null>;
  holderOf: (sessionId: string) => string | null;
  findHolder: (sessionId: string) => Promise<string | null>;
  delegations: Pick<Delegations, 'load' | 'all' | 'mirror'>;
  reread: (nodeId: string) => void;
  wait?: typeof waitFor;
  logger?: Pick<Console, 'warn'>;
}) {
  const stopping = new AbortController();
  const instance = randomUUID();
  const inFlight = new Map<string, Promise<void>>();
  let running: Promise<void> | null = null;
  let lastReason = '';
  let isCopyFailing = false;

  const call = async (method: 'GET' | 'POST', path: string, body: string | null = null, { contentType = 'application/json', timeoutMs = CALL_TIMEOUT_MS } = {}) => {
    const response = await upstream.request({
      method, path: `${MACHINE_BRIDGE_ROUTE}${path}`, timeoutMs, signal: stopping.signal,
      ...(body !== null && { body, headers: { 'content-type': contentType, 'content-length': Buffer.byteLength(body) } }),
    });
    const text = await readBoundedBody(response, BRIDGE_ANSWER_BYTES);
    if (response.statusCode !== 200 && response.statusCode !== 204) throw new AgentStatusError(response.statusCode);
    return text;
  };

  const liveOf = (nodeId: string): BridgeLive => {
    const { reach, route, status, projects, checkedAt } = host.liveOf(nodeId);
    return { reach, route, status, projects, checkedAt };
  };

  const nodeOf = async (nodeId: string, needsAgents: boolean) => {
    const node = (await host.known()).find((entry) => entry.id === nodeId);
    if (!node) throw new BridgeRefusal('node_unreachable', 'This machine is no longer in Settings > Machines');
    if (needsAgents && !node.agents) throw new BridgeRefusal('node_refused', `Agents are turned off for ${node.name}. The person can turn them on in Settings > Machines.`);
    return node;
  };

  const readState = async (): Promise<BridgeState> => {
    const [hub, nodes] = await Promise.all([hubId(), host.known()]);
    return {
      hub,
      machines: nodes.map((node) => ({
        node: {
          id: node.id, name: node.name, serverId: node.serverId, auto: node.auto, agents: node.agents,
          last: node.last && { version: node.last.version, platform: node.last.platform, capabilities: node.last.capabilities },
          routes: node.routes.map(({ kind }) => ({ kind })),
        },
        live: node.agents ? liveOf(node.id) : { reach: host.liveOf(node.id).reach, route: null, status: null, projects: null, checkedAt: null },
      })),
    };
  };

  const perform = async (request: BridgeWork): Promise<{ status: number; text: string }> => {
    const json = (value: BridgeState | BridgeStatus | BridgeHolder | Record<string, never>) => ({ status: 200, text: JSON.stringify(value) });
    switch (request.kind) {
      case 'state': return json(await readState());
      case 'want':
        await nodeOf(request.nodeId, false);
        host.want(request.nodeId);
        return json({});
      case 'status': {
        await nodeOf(request.nodeId, true);
        const answered = await askStatus(request.nodeId, request.timeoutMs) !== null;
        return json({ answered, live: liveOf(request.nodeId) });
      }
      case 'holder': return json({ nodeId: request.search ? await findHolder(request.sessionId) : holderOf(request.sessionId) });
      case 'request': {
        const permission = bridgePermission(request);
        if (permission === null) throw new BridgeRefusal('node_refused', 'Agents cannot send this request to another machine');
        await nodeOf(request.nodeId, permission === 'agents');
        host.want(request.nodeId);
        const answer = await host.request(request.nodeId, {
          method: request.method, path: request.path, timeoutMs: request.timeoutMs, body: request.body === null ? null : Buffer.from(request.body, 'utf8'),
          headers: request.body === null ? { accept: 'application/json' } : { accept: 'application/json', 'content-type': 'application/json' },
        });
        const text = await readAnswerText(answer.body, BRIDGE_ANSWER_BYTES);
        if (bridgeActionOf(request.body) === 'session.create' && answer.status < 300) reread(request.nodeId);
        return { status: answer.status, text };
      }
    }
  };

  // Sending one twice is safe: the agent server ignores an answer to a request it no longer waits for.
  const post = async (path: string, body: string, contentType?: string) => {
    for (let retryMs = FIRST_RETRY_MS; ; retryMs *= 2) {
      try {
        return await call('POST', path, body, contentType ? { contentType } : {});
      } catch (error) {
        const isRefused = error instanceof AgentStatusError && error.status < 500;
        if (isRefused || retryMs > LAST_POST_RETRY_MS || stopping.signal.aborted) throw error;
      }
      await wait(retryMs, stopping.signal);
    }
  };

  const failureFor = <Failure,>(request: BridgeWork, error: Failure) => {
    if (error instanceof BridgeRefusal) return { code: error.code, message: error.message };
    const code = failureCode(error) ?? '';
    const known = Object.hasOwn(FAILURE_TEXT, code) ? code : 'node_unreachable';
    const reason = shortText(failureMessage(error));
    if (reason !== lastReason && !stopping.signal.aborted) logger.warn(`[nodes] a request of an agent (${request.kind}) failed: ${reason}`);
    lastReason = reason;
    return { code: known, message: FAILURE_TEXT[known] ?? '' };
  };

  const serve = async (id: string, request: BridgeWork) => {
    const outcome = await perform(request).catch((error) => failureFor(request, error));
    if ('code' in outcome) await post(`/failure/${id}`, JSON.stringify(outcome));
    else await post(`/answer/${id}?status=${outcome.status}`, outcome.text, 'application/octet-stream');
  };

  const connect = async () => {
    const copy = await delegations.load().then(() => delegations.all(), (error: Error) => error);
    const isUnreadable = copy instanceof Error;
    await post('/connect', JSON.stringify({ instance, working: [...inFlight.keys()], delegations: isUnreadable ? null : copy })).catch((error) => {
      if (isUnreadable && error instanceof AgentStatusError && error.status === 409) throw new Error(`the records of sessions on other machines cannot be read, and the agent server has none: ${copy.message}`);
      throw error;
    });
  };

  const copyRecords = async (records: readonly unknown[]) => {
    try {
      for (const nodeId of await delegations.mirror(records)) reread(nodeId);
      isCopyFailing = false;
    } catch (error) {
      if (!isCopyFailing) logger.warn(`[nodes] the records of sessions on other machines could not be copied from the agent server: ${failureMessage(error)}`);
      isCopyFailing = true;
    }
    return !isCopyFailing;
  };

  const follow = async () => {
    await connect();
    let known = '';
    while (!stopping.signal.aborted) {
      const askedAt = Date.now();
      const text = await call('GET', `/next?instance=${instance}&known=${encodeURIComponent(known)}`, null, { timeoutMs: POLL_TIMEOUT_MS });
      const page = text === '' ? null : bridgePageSchema.parse(JSON.parse(text));
      if (!page?.work && !page?.delegations) {
        // The agent server holds a poll it has nothing for. One that does not must not turn this into a busy loop.
        if (Date.now() - askedAt < FIRST_RETRY_MS) await wait(FIRST_RETRY_MS, stopping.signal);
        continue;
      }
      // Until the copy is saved, `known` stays behind and the agent server sends the records again.
      if (!page.delegations || await copyRecords(page.delegations)) known = page.revision;
      else if (!page.work) await wait(FIRST_RETRY_MS, stopping.signal);
      if (!page.work || inFlight.has(page.work.id)) continue;
      const { id, request } = page.work;
      inFlight.set(id, serve(id, request)
        .catch((error) => { if (!stopping.signal.aborted) logger.warn(`[nodes] an answer of a machine did not reach the agent server: ${failureMessage(error)}`); })
        .finally(() => { inFlight.delete(id); }));
      if (inFlight.size >= MAX_IN_FLIGHT) await Promise.race(inFlight.values());
    }
  };

  const run = async () => {
    let retryMs = FIRST_RETRY_MS;
    while (!stopping.signal.aborted) {
      const startedAt = Date.now();
      await follow().catch((error) => {
        if (stopping.signal.aborted) return;
        if (Date.now() - startedAt > LAST_RETRY_MS) retryMs = FIRST_RETRY_MS;
        if (retryMs === FIRST_RETRY_MS) logger.warn(`[nodes] agents cannot use other machines for now: ${failureMessage(error)}`);
      });
      if (stopping.signal.aborted) return;
      await wait(retryMs, stopping.signal);
      retryMs = Math.min(retryMs * 2, LAST_RETRY_MS);
    }
  };

  return {
    start: () => { running ??= run(); },
    /** A machine has a new result: the agent server collects it now instead of on its next sweep. */
    announceOutbox: (nodeId: string) => { void call('POST', `/outbox/${encodeURIComponent(nodeId)}`).catch(() => undefined); },
    close: () => { stopping.abort(); },
  };
}
