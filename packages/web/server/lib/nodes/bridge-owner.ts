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
const MAX_IN_FLIGHT = 32;
const FIRST_RETRY_MS = 1_000;
const LAST_RETRY_MS = 30_000;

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
  const inFlight = new Set<Promise<void>>();
  let running: Promise<void> | null = null;

  const call = async (method: 'GET' | 'POST', path: string, body: string | null = null, { contentType = 'application/json', timeoutMs = CALL_TIMEOUT_MS } = {}) => {
    const response = await upstream.request({
      method, path: `${MACHINE_BRIDGE_ROUTE}${path}`, timeoutMs, signal: stopping.signal,
      ...(body !== null && { body, headers: { 'content-type': contentType, 'content-length': Buffer.byteLength(body) } }),
    });
    const text = await readBoundedBody(response, BRIDGE_ANSWER_BYTES);
    if (response.statusCode !== 200 && response.statusCode !== 204) throw new Error(`the agent server answered ${response.statusCode}`);
    return text;
  };

  const liveOf = (nodeId: string): BridgeLive => {
    const { reach, route, status, projects, checkedAt } = host.liveOf(nodeId);
    return { reach, route, status, projects, checkedAt };
  };

  const nodeOf = async (nodeId: string, needsAgents: boolean) => {
    const node = (await host.known()).find((entry) => entry.id === nodeId);
    if (!node) throw new NodeError('node_unreachable', 'This machine is no longer in Settings > Machines');
    if (needsAgents && !node.agents) throw new NodeError('node_refused', `Agents are turned off for ${node.name}. The person can turn them on in Settings > Machines.`);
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
        if (permission === null) throw new NodeError('node_refused', 'Agents cannot send this request to another machine');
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

  // A 401 on a body is refused before it is read, so the renewed login may send it once more.
  const deliver = (path: string, body: string, contentType?: string) => {
    const send = () => call('POST', path, body, contentType ? { contentType } : {});
    return send().catch((error) => {
      if (failureCode(error) === 'agent_session_expired') return send();
      throw error;
    });
  };

  const serve = async (id: string, request: BridgeWork) => {
    const outcome = await perform(request).catch((error) => ({ code: failureCode(error) ?? 'node_unreachable', message: shortText(failureMessage(error)) }));
    if ('code' in outcome) await deliver(`/failure/${id}`, JSON.stringify(outcome));
    else await deliver(`/answer/${id}?status=${outcome.status}`, outcome.text, 'application/octet-stream');
  };

  const follow = async () => {
    const instance = randomUUID();
    await delegations.load();
    await deliver('/connect', JSON.stringify({ instance, delegations: delegations.all() }));
    let known = '';
    while (!stopping.signal.aborted) {
      const text = await call('GET', `/next?instance=${instance}&known=${encodeURIComponent(known)}`, null, { timeoutMs: POLL_TIMEOUT_MS });
      if (text === '') continue;
      const page = bridgePageSchema.parse(JSON.parse(text));
      if (page.delegations) for (const nodeId of await delegations.mirror(page.delegations)) reread(nodeId);
      known = page.revision;
      if (!page.work) continue;
      const served = serve(page.work.id, page.work.request)
        .catch((error) => { if (!stopping.signal.aborted) logger.warn(`[nodes] an answer of a machine did not reach the agent server: ${failureMessage(error)}`); })
        .finally(() => { inFlight.delete(served); });
      inFlight.add(served);
      if (inFlight.size >= MAX_IN_FLIGHT) await Promise.race(inFlight);
    }
  };

  const run = async () => {
    let retryMs = FIRST_RETRY_MS;
    while (!stopping.signal.aborted) {
      const startedAt = Date.now();
      await follow().catch((error) => {
        if (stopping.signal.aborted) return;
        if (Date.now() - startedAt > LAST_RETRY_MS) retryMs = FIRST_RETRY_MS;
        if (retryMs === FIRST_RETRY_MS) logger.warn(`[nodes] agents cannot use other machines until the agent server answers: ${failureMessage(error)}`);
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
