import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { SessionInfo } from '@opencode/client';
import { sessionParentId } from '../session-lineage.js';
import { botSetupFailure, botSetupIdentitySchema, botSetupInputSchema, botSetupProposalSchema } from './setup-contract.js';
import type { BotSetupProposal } from './setup-contract.js';
import type { PublicBotIdentity } from './identities.js';

type SetupProject = { readonly id: string; readonly path: string; readonly label?: string | undefined };
export type BotSetupCatalog = {
  readonly listProjects: () => Promise<readonly SetupProject[]>;
  readonly listIdentities: () => Promise<readonly PublicBotIdentity[]>;
};
type AgentOptions = BotSetupCatalog & {
  readonly supported: boolean;
  readonly isEnabled: () => Promise<boolean>;
  readonly readSession: (sessionId: string) => Promise<SessionInfo>;
  readonly isBotSession: (sessionId: string) => Promise<boolean>;
};
const sessionSchema = z.object({
  id: z.string().min(1), parentID: z.string().nullish(),
  metadata: z.object({ openchamber: z.object({ automation: z.unknown().optional(), kind: z.string().optional() }).passthrough().optional() }).passthrough().nullish(),
  time: z.object({ archived: z.number().nullish() }).passthrough().optional(),
}).passthrough();
const callSchema = z.object({ action: z.enum(['setup.catalog', 'setup.prepare']), proposal: botSetupInputSchema.optional() }).strict();

export function createBotSetupAgent({ supported, isEnabled, readSession, isBotSession, listProjects, listIdentities }: AgentOptions) {
  const proposals = new Map<string, BotSetupProposal>();
  const calls = new Map<string, { readonly input: string; readonly pending: Promise<BotSetupProposal> }>();
  const ordinarySession = async (sessionId: string) => {
    if (!supported) throw botSetupFailure('BOT_SETUP_PLACEMENT_UNSUPPORTED', 501);
    if (!await isEnabled()) throw botSetupFailure('BOT_SETUP_DISABLED', 403);
    const session = sessionSchema.parse(await readSession(sessionId));
    if (session.id !== sessionId || sessionParentId(session) || session.time?.archived
      || session.metadata?.openchamber?.automation || session.metadata?.openchamber?.kind === 'operator-child'
      || await isBotSession(sessionId)) throw botSetupFailure('BOT_SETUP_ORDINARY_SESSION_REQUIRED', 403);
  };
  const catalog = async () => ({
    projects: (await listProjects()).map(({ id, path, label }) => ({ id, path, label: label ?? id })),
    identities: (await listIdentities()).map((entry) => botSetupIdentitySchema.parse({
      id: entry.id, revision: entry.revision, label: entry.label, kind: entry.kind,
    })),
  });
  return {
    async execute(request: { readonly sessionId: string; readonly callId: string; readonly input: unknown }) {
      await ordinarySession(request.sessionId);
      const call = callSchema.parse(request.input);
      switch (call.action) {
      case 'setup.catalog': return catalog();
      case 'setup.prepare': {
        const input = botSetupInputSchema.parse(call.proposal);
        const key = JSON.stringify([request.sessionId, request.callId]);
        const encoded = JSON.stringify(input);
        const previous = calls.get(key);
        if (previous) {
          if (previous.input !== encoded) throw botSetupFailure('BOT_SETUP_CALL_CHANGED');
          return { proposalId: (await previous.pending).id };
        }
        if (calls.size >= 200) throw botSetupFailure('BOT_SETUP_CAPACITY');
        const pending = (async () => {
          const choices = await catalog();
          const projects = input.projects.map(({ projectId, access }) => {
            const project = choices.projects.find((entry) => entry.id === projectId);
            if (!project) throw botSetupFailure('BOT_SETUP_PROJECT_UNAVAILABLE');
            return { ...project, access };
          });
          const identities = input.identities.map((reference) => {
            const identity = choices.identities.find((entry) => entry.id === reference.id && entry.revision === reference.revision);
            if (!identity) throw botSetupFailure('BOT_SETUP_IDENTITY_UNAVAILABLE');
            return identity;
          });
          const services = identities.map((entry) => entry.kind.split('-')[0]);
          if (new Set(services).size !== services.length) throw botSetupFailure('BOT_SETUP_IDENTITY_UNAVAILABLE');
          const proposal = botSetupProposalSchema.parse({ id: randomUUID(), sessionId: request.sessionId, callId: request.callId, input, projects, identities });
          proposals.set(proposal.id, structuredClone(proposal));
          return proposal;
        })();
        calls.set(key, { input: encoded, pending });
        try { return { proposalId: (await pending).id }; }
        catch (error) { calls.delete(key); throw error; }
      }
      default: call.action satisfies never; throw botSetupFailure('BOT_SETUP_INVALID_REQUEST', 400);
      }
    },
    async read(id: string) {
      const proposal = proposals.get(id);
      if (!proposal) throw botSetupFailure('BOT_SETUP_PROPOSAL_UNAVAILABLE', 404);
      await ordinarySession(proposal.sessionId);
      return structuredClone(proposal);
    },
  };
}
