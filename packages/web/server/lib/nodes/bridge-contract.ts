import { z } from 'zod';

import { nodeLiveStatusSchema } from './host.js';
import { projectSchema } from './project-report.js';
import { NODE_ID } from './registry.js';
import type { NodeRecord, NodeRoute } from './registry.js';

export const MACHINE_BRIDGE_ROUTE = '/api/openchamber/machine-bridge';
/** How long the agent holds a poll with nothing to hand out. */
export const BRIDGE_HOLD_MS = 20_000;
/** The largest answer of a machine that crosses, the limit the hub reads itself. */
export const BRIDGE_ANSWER_BYTES = 8 * 1024 * 1024;

/** What agent work needs of a machine's record. No address, token or window crosses to the agent. */
export type WorkNode = Pick<NodeRecord, 'id' | 'name' | 'serverId' | 'auto' | 'agents'> & {
  last: Pick<NonNullable<NodeRecord['last']>, 'version' | 'platform' | 'capabilities'> | null;
  routes: readonly Pick<NodeRoute, 'kind'>[];
};

const routeKind = z.enum(['direct', 'ssh', 'forward', 'relay']);
const nodeId = z.string().regex(NODE_ID);

export const bridgeLiveSchema = z.object({
  reach: z.enum(['checking', 'online', 'unreachable', 'needs_update', 'refused']),
  route: routeKind.nullable(),
  status: nodeLiveStatusSchema.nullable(),
  projects: z.array(projectSchema).nullable(),
  checkedAt: z.number().nullable(),
});
export type BridgeLive = z.infer<typeof bridgeLiveSchema>;

export const bridgeStateSchema = z.object({
  hub: z.string().nullable(),
  machines: z.array(z.object({
    node: z.object({
      id: nodeId, name: z.string(), serverId: z.string(), auto: z.boolean(), agents: z.boolean(),
      last: z.object({ version: z.string(), platform: z.string(), capabilities: z.array(z.string()) }).nullable(),
      routes: z.array(z.object({ kind: routeKind })),
    }),
    live: bridgeLiveSchema,
  })),
});
export type BridgeState = z.infer<typeof bridgeStateSchema>;

export const bridgeStatusSchema = z.object({ answered: z.boolean(), live: bridgeLiveSchema });
export type BridgeStatus = z.infer<typeof bridgeStatusSchema>;
export const bridgeHolderSchema = z.object({ nodeId: nodeId.nullable() });
export type BridgeHolder = z.infer<typeof bridgeHolderSchema>;

const timeoutMs = z.number().int().positive().max(5 * 60_000);
const workSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('state') }),
  z.object({ kind: z.literal('want'), nodeId }),
  z.object({ kind: z.literal('status'), nodeId, timeoutMs }),
  z.object({ kind: z.literal('holder'), sessionId: z.string().min(1), search: z.boolean() }),
  z.object({ kind: z.literal('request'), nodeId, method: z.enum(['GET', 'POST']), path: z.string(), body: z.string().nullable(), timeoutMs }),
]);
export type BridgeWork = z.infer<typeof workSchema>;

/** One answer to a poll: a piece of work, the agent's delegation records when the front door's copy is old, or both. */
export const bridgePageSchema = z.object({
  revision: z.string(),
  delegations: z.array(z.unknown()).optional(),
  work: z.object({ id: z.string().uuid(), request: workSchema }).nullable(),
});

/**
 * `instance` names the front door's process and `working` the requests it still has, so the agent server knows which
 * ones a broken connection lost. `delegations` is null when the front door cannot read its copy of the records.
 */
export const bridgeConnectSchema = z.object({ instance: z.string().uuid(), working: z.array(z.string()), delegations: z.array(z.unknown()).nullable() });
export const bridgeFailureSchema = z.object({ code: z.string(), message: z.string() });
