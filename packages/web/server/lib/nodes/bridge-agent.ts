import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import type { Application, ExpressFactory, Request, Response } from '../shared/http-contracts.js';
import {
  BRIDGE_ANSWER_BYTES, BRIDGE_HOLD_MS, MACHINE_BRIDGE_ROUTE, bridgeConnectSchema, bridgeFailureSchema, bridgeHolderSchema, bridgeStateSchema, bridgeStatusSchema,
} from './bridge-contract.js';
import type { BridgeLive, BridgeWork, WorkNode } from './bridge-contract.js';
import type { DelegationRequest } from './delegation.js';
import type { Delegations } from './delegations.js';
import { NodeError } from './errors.js';

const STATE_TIMEOUT_MS = 5_000;
const STATE_FRESH_MS = 1_000;
const HOLDER_TIMEOUT_MS = 15_000;
/** The front door polls again at once, so a longer silence means it is gone. */
const SILENCE_MS = 5_000;
/** The front door ends a request at its own deadline; this waits for that answer. */
const ANSWER_MARGIN_MS = 5_000;
const WANT_REPEAT_MS = 30_000;
const CONNECT_LIMIT = '4mb';

const UNKNOWN_LIVE: BridgeLive = { reach: 'checking', route: null, status: null, projects: null, checkedAt: null };
const AWAY_LIVE: BridgeLive = { ...UNKNOWN_LIVE, reach: 'unreachable' };
const away = () => new NodeError('node_unreachable', 'The OpenChamber server that holds the machines is not connected right now');
const lost = () => new NodeError('node_unreachable', 'The connection to the machine broke before its answer arrived, so this may already have been done there');
/** The least time a machine gets to answer a request that waited here. */
const LEAST_TIME_LEFT_MS = 1_000;

interface Answer {
  status: number;
  text: string;
}

interface Pending {
  request: BridgeWork;
  askedAt: number;
  isHandedOut: boolean;
  settle: (outcome: Answer | Error) => void;
}

interface Poll {
  res: Response;
  known: string;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * The machines of the front door, for the work of agents on the agent server. The agent never calls the front door: it
 * leaves each request here and the front door, which holds the addresses and tokens, collects it and brings the answer.
 */
export function createAgentMachineBridge({ delegations, isBlocked, now = Date.now, holdMs = BRIDGE_HOLD_MS, silenceMs = SILENCE_MS }: {
  delegations: Pick<Delegations, 'load' | 'adopt' | 'all' | 'revision'>;
  isBlocked: () => boolean;
  now?: () => number;
  holdMs?: number;
  silenceMs?: number;
}) {
  const pending = new Map<string, Pending>();
  const queue: string[] = [];
  const lives = new Map<string, BridgeLive>();
  const wantedAt = new Map<string, number>();
  let nodes: WorkNode[] = [];
  let hub: string | null = null;
  let stateReadAt = -Infinity;
  let readingState: Promise<void> | null = null;
  let instance: string | null = null;
  let poll: Poll | null = null;
  let heardAt = -Infinity;
  let silence: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const isConnected = () => !closed && instance !== null && (poll !== null || now() - heardAt < silenceMs);

  // Work nobody collected is refused once the front door stays silent, so an agent is not left waiting for its deadline.
  const pollEnded = (isAlive: boolean) => {
    poll = null;
    heardAt = isAlive ? now() : -Infinity;
    clearTimeout(silence);
    silence = setTimeout(() => {
      if (poll) return;
      for (const item of [...pending.values()]) if (!item.isHandedOut) item.settle(away());
    }, silenceMs);
    silence.unref?.();
  };

  const endPoll = () => {
    if (!poll) return;
    clearTimeout(poll.timer);
    poll.res.status(204).end();
    pollEnded(true);
  };

  // The asker's deadline runs while a request waits here, so the machine gets only what is left of it.
  const withTimeLeft = ({ request, askedAt }: Pending): BridgeWork => ('timeoutMs' in request
    ? { ...request, timeoutMs: Math.max(LEAST_TIME_LEFT_MS, request.timeoutMs - (now() - askedAt)) }
    : request);

  const handOut = () => {
    if (!poll) return;
    while (queue[0] !== undefined && !pending.has(queue[0])) queue.shift();
    const revision = delegations.revision();
    const id = queue.shift();
    const item = id === undefined ? undefined : pending.get(id);
    if (!item && poll.known === revision) return;
    const { res, known, timer } = poll;
    clearTimeout(timer);
    pollEnded(true);
    if (id !== undefined && item) {
      item.isHandedOut = true;
      res.once('close', () => {
        if (res.writableFinished || pending.get(id) !== item) return;
        item.isHandedOut = false;
        queue.unshift(id);
        handOut();
      });
    }
    res.json({ revision, ...(known !== revision && { delegations: delegations.all() }), work: id !== undefined && item ? { id, request: withTimeLeft(item) } : null });
  };

  const ask = (request: BridgeWork, timeoutMs: number) => new Promise<Answer>((resolve, reject) => {
    if (!isConnected()) {
      reject(away());
      return;
    }
    const id = randomUUID();
    const settle = (outcome: Answer | Error) => {
      if (!pending.delete(id)) return;
      clearTimeout(timer);
      if (outcome instanceof Error) reject(outcome);
      else resolve(outcome);
    };
    const timer = setTimeout(() => settle(new NodeError('node_unreachable', 'The machine did not answer in time')), timeoutMs + ANSWER_MARGIN_MS);
    timer.unref?.();
    pending.set(id, { request, askedAt: now(), isHandedOut: false, settle });
    queue.push(id);
    handOut();
  });

  const readState = async () => {
    const { text } = await ask({ kind: 'state' }, STATE_TIMEOUT_MS);
    const state = bridgeStateSchema.parse(JSON.parse(text));
    hub = state.hub;
    nodes = state.machines.map(({ node }) => node);
    lives.clear();
    for (const { node, live } of state.machines) lives.set(node.id, live);
    stateReadAt = now();
  };

  const known = async (): Promise<WorkNode[]> => {
    if (isConnected() && now() - stateReadAt >= STATE_FRESH_MS) {
      readingState ??= readState()
        .catch((error: Error) => { console.warn(`[nodes] the machines could not be read from the front door: ${error.message}`); })
        .finally(() => { readingState = null; });
      await readingState;
    }
    return nodes;
  };

  const liveOf = (nodeId: string) => (isConnected() ? lives.get(nodeId) ?? UNKNOWN_LIVE : AWAY_LIVE);

  const want = (nodeId: string) => {
    if (now() - (wantedAt.get(nodeId) ?? -Infinity) < WANT_REPEAT_MS || !isConnected()) return;
    wantedAt.set(nodeId, now());
    void ask({ kind: 'want', nodeId }, STATE_TIMEOUT_MS).catch(() => { wantedAt.delete(nodeId); });
  };

  const request = async (nodeId: string, { method, path, body, timeoutMs }: DelegationRequest) => {
    const answer = await ask({ kind: 'request', nodeId, method: method === 'POST' ? 'POST' : 'GET', path, body: body?.toString('utf8') ?? null, timeoutMs }, timeoutMs);
    return { status: answer.status, body: Readable.from([Buffer.from(answer.text, 'utf8')]) };
  };

  const askStatus = async (nodeId: string, timeoutMs: number) => {
    const { answered, live } = bridgeStatusSchema.parse(JSON.parse((await ask({ kind: 'status', nodeId, timeoutMs }, timeoutMs)).text));
    lives.set(nodeId, live);
    return answered ? live.status : null;
  };

  const askHolder = async (sessionId: string, search: boolean) => {
    if (!isConnected()) return null;
    return bridgeHolderSchema.parse(JSON.parse((await ask({ kind: 'holder', sessionId, search }, HOLDER_TIMEOUT_MS)).text)).nodeId;
  };
  const findHolder = (sessionId: string) => askHolder(sessionId, true);
  /** Asked about a session that already runs, so a front door that cannot say must not cost the session its record. */
  const claimantOf = (sessionId: string) => askHolder(sessionId, false).catch((error: Error) => {
    console.warn(`[nodes] the front door did not say which machine holds ${sessionId}: ${error.message}`);
    return null;
  });

  const connect = async (next: string, working: readonly string[], records: readonly unknown[] | null) => {
    if (!await delegations.adopt(records)) return false;
    endPoll();
    instance = next;
    heardAt = now();
    stateReadAt = -Infinity;
    wantedAt.clear();
    // What the former connection took may have reached a machine, so it is not sent again.
    for (const [id, item] of [...pending]) if (item.isHandedOut && !working.includes(id)) item.settle(lost());
    return true;
  };

  const registerRoutes = (app: Application, { json, raw }: Pick<ExpressFactory, 'json' | 'raw'>, { onConnect, onOutbox }: { onConnect: () => void; onOutbox: (nodeId: string) => void }) => {
    app.use(MACHINE_BRIDGE_ROUTE, (_req, res, next) => {
      res.set('Cache-Control', 'no-store');
      next();
    });

    app.post(`${MACHINE_BRIDGE_ROUTE}/connect`, json({ limit: CONNECT_LIMIT }), async (req, res) => {
      const body = bridgeConnectSchema.safeParse(req.body);
      if (!body.success) return res.status(400).json({ code: 'invalid_request' });
      if (!await connect(body.data.instance, body.data.working, body.data.delegations)) return res.status(409).json({ code: 'records_unreadable' });
      res.status(204).end();
      onConnect();
    });

    app.get(`${MACHINE_BRIDGE_ROUTE}/next`, async (req: Request, res: Response) => {
      await delegations.load();
      if (closed || req.query.instance !== instance) return res.status(409).json({ code: 'not_connected' });
      endPoll();
      heardAt = now();
      const current: Poll = { res, known: String(req.query.known ?? ''), timer: setTimeout(endPoll, holdMs) };
      current.timer.unref?.();
      poll = current;
      res.once('close', () => {
        if (poll !== current) return;
        clearTimeout(current.timer);
        pollEnded(false);
      });
      handOut();
    });

    const settling = (settle: (req: Request, item: Pending) => boolean) => (req: Request, res: Response) => {
      heardAt = now();
      const item = pending.get(String(req.params.id));
      if (item && !settle(req, item)) return res.status(400).json({ code: 'invalid_request' });
      return res.status(204).end();
    };
    app.post(`${MACHINE_BRIDGE_ROUTE}/answer/:id`, raw({ type: () => true, limit: BRIDGE_ANSWER_BYTES }), settling((req, item) => {
      const status = Number(req.query.status);
      if (!Number.isInteger(status) || status < 100 || status > 599) return false;
      item.settle({ status, text: Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '' });
      return true;
    }));
    app.post(`${MACHINE_BRIDGE_ROUTE}/failure/:id`, json({ limit: '16kb' }), settling((req, item) => {
      const failure = bridgeFailureSchema.safeParse(req.body);
      if (failure.success) item.settle(new NodeError(failure.data.code, failure.data.message));
      return failure.success;
    }));

    app.post(`${MACHINE_BRIDGE_ROUTE}/outbox/:nodeId`, (req, res) => {
      res.status(204).end();
      onOutbox(String(req.params.nodeId));
    });
  };

  return {
    host: { known, liveOf, reachOf: (nodeId: string) => liveOf(nodeId).reach, request, want, isBlocked },
    hubId: async () => {
      await known();
      return hub;
    },
    askStatus,
    findHolder,
    claimantOf,
    /** The records changed: the front door gets them with its next poll, which may be waiting already. */
    recordsChanged: handOut,
    registerRoutes,
    close: () => {
      closed = true;
      endPoll();
      clearTimeout(silence);
      for (const item of [...pending.values()]) item.settle(away());
    },
  };
}
