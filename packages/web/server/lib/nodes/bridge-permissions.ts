import { z } from 'zod';

import { NODE_SQUAD_CAPABILITY } from '../node-self/status.js';
import { MACHINE_AGENT_PATH } from '../workflows/machine-agents.js';
import { HOLDER_AGENT_ACTIONS, NODE_AGENT_ROUTE, SESSION_BY_ID_ACTIONS, TARGETED_AGENT_ACTIONS } from './agent-actions.js';
import type { BridgeWork } from './bridge-contract.js';
import { NEW_WORK_ACTIONS } from './workflow-agents.js';

const CONTROL_ROUTE = '/api/openchamber/control';
const OUTBOX_ROUTE = '/api/openchamber/node/outbox';
const CONTROL_ACTIONS: ReadonlySet<string> = new Set(['session.create', 'models.search', ...SESSION_BY_ID_ACTIONS]);
const RUNNING_WORK_ACTIONS: ReadonlySet<string> = new Set(['workflow-agent.attach', 'workflow-agent.interrupt', 'workflow-agent.cancel-admission', 'workflow-agent.usage']);
const actionSchema = z.object({ action: z.string() });

export const bridgeActionOf = (body: string | null) => {
  try {
    return actionSchema.safeParse(JSON.parse(body ?? '')).data?.action ?? '';
  } catch {
    return '';
  }
};

/**
 * What a request of the agent needs before the front door sends it with the hub's token: `agents` for the machine's
 * "Agents can use this machine", `known` for what finishes work already there, null for a request agent work never makes.
 */
export const bridgePermission = ({ method, path, body }: Pick<Extract<BridgeWork, { kind: 'request' }>, 'method' | 'path' | 'body'>): 'agents' | 'known' | null => {
  if (method === 'GET') {
    if (path === '/api/openchamber/node/status' || path === '/api/openchamber/node/projects') return 'agents';
    return path === OUTBOX_ROUTE || (path.startsWith(`${OUTBOX_ROUTE}?after=`) && !/[&#]/.test(path)) ? 'known' : null;
  }
  if (path === `${OUTBOX_ROUTE}/ack`) return 'known';
  const action = bridgeActionOf(body);
  if (path === CONTROL_ROUTE) return CONTROL_ACTIONS.has(action) ? 'agents' : null;
  if (path === NODE_AGENT_ROUTE) return TARGETED_AGENT_ACTIONS.has(action) || HOLDER_AGENT_ACTIONS.has(action) ? 'agents' : null;
  if (path !== MACHINE_AGENT_PATH) return null;
  if (RUNNING_WORK_ACTIONS.has(action)) return 'known';
  return NEW_WORK_ACTIONS.has(action) || action === NODE_SQUAD_CAPABILITY ? 'agents' : null;
};
