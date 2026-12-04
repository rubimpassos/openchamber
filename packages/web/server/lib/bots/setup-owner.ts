import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { botDefinitionSchema } from './config.js';
import { botSetupFailure, botSetupProposalSchema, type BotSetupProposal } from './setup-contract.js';
import type { BotSetupCatalog } from './setup-agent.js';
import type { createBotsConfig } from './config.js';
import type { BotDefinition } from './config.js';

type OwnerOptions = BotSetupCatalog & {
  readonly config: Pick<ReturnType<typeof createBotsConfig>, 'readDefinitions' | 'createDefinition'>;
  readonly readProposal: (id: string) => Promise<BotSetupProposal>;
  readonly onCreated: (projectId: string) => void;
};

export function createBotSetupOwner({ config, readProposal, listProjects, listIdentities, onCreated }: OwnerOptions) {
  type Review = Extract<Awaited<ReturnType<typeof prepareReview>>, { kind: 'review' }>;
  const reviews = new Map<string, Review>();
  const reviewForProposal = new Map<string, string>();
  const commits = new Map<string, Promise<{ readonly bot: BotDefinition; readonly revision: number }>>();
  const currentDefinition = async (proposal: z.output<typeof botSetupProposalSchema>) => {
    const projects = await listProjects();
    if (proposal.projects.length !== proposal.input.projects.length || proposal.projects.some((project) =>
      !projects.some((current) => current.id === project.id && current.path === project.path)
      || !proposal.input.projects.some((input) => input.projectId === project.id && input.access === project.access))) {
      throw botSetupFailure('BOT_SETUP_PROJECT_UNAVAILABLE');
    }
    const inventory = await listIdentities();
    const identity: BotDefinition['identity'] = {};
    if (proposal.identities.length !== proposal.input.identities.length) throw botSetupFailure('BOT_SETUP_IDENTITY_UNAVAILABLE');
    const services = new Set<string>();
    for (const reference of proposal.identities) {
      const current = inventory.find((entry) => entry.id === reference.id && entry.revision === reference.revision && entry.kind === reference.kind);
      if (!current || !proposal.input.identities.some((entry) => entry.id === reference.id && entry.revision === reference.revision)) throw botSetupFailure('BOT_SETUP_IDENTITY_UNAVAILABLE');
      const service = current.kind.split('-')[0] ?? '';
      if (services.has(service)) throw botSetupFailure('BOT_SETUP_IDENTITY_UNAVAILABLE');
      services.add(service);
      switch (current.kind) {
      case 'github-account':
        if (!current.accountId) throw botSetupFailure('BOT_SETUP_IDENTITY_UNAVAILABLE');
        identity.github = { kind: 'account', accountId: current.accountId }; break;
      case 'github-app': identity.github = { kind: 'app', identityId: current.id }; break;
      case 'jira-account': case 'jira-service': case 'jira-oauth': identity.jira = { identityId: current.id }; break;
      case 'discord-app': identity.discord = { identityId: current.id }; break;
      default: current.kind satisfies never; throw botSetupFailure('BOT_SETUP_IDENTITY_UNAVAILABLE');
      }
    }
    return botDefinitionSchema.parse({ id: `bot_${proposal.id}`, name: proposal.input.name, mission: proposal.input.mission,
      projects: Object.fromEntries(proposal.projects.map((entry) => [entry.id, entry.access])), identity,
      schedule: { kind: 'manual' }, source: { kind: 'manual' } });
  };
  const prepareReview = async ({ proposalId: id, sessionId, callId }: { readonly proposalId: string; readonly sessionId: string; readonly callId: string }) => {
    const { revision, definitions } = await config.readDefinitions([]);
    const saved = definitions.find((entry) => entry.id === `bot_${id}`);
    if (saved) return { kind: 'created' as const, bot: saved };
    const proposal = botSetupProposalSchema.parse(await readProposal(id));
    if (proposal.id !== id || proposal.sessionId !== sessionId || proposal.callId !== callId) throw botSetupFailure('BOT_SETUP_PROPOSAL_UNAVAILABLE', 404);
    const definition = await currentDefinition(proposal);
    return { kind: 'review' as const, reviewId: randomUUID(), proposal, definition, expectedRevision: revision };
  };
  return {
    async review(origin: Parameters<typeof prepareReview>[0]) {
      const review = await prepareReview(origin);
      if (review.kind === 'created') return review;
      const previousId = reviewForProposal.get(origin.proposalId);
      const previous = previousId ? reviews.get(previousId) : undefined;
      if (previous && previous.expectedRevision === review.expectedRevision) return structuredClone(previous);
      if (!previous && reviews.size >= 200) throw botSetupFailure('BOT_SETUP_CAPACITY');
      if (previous) {
        reviews.delete(previous.reviewId);
        commits.delete(previous.reviewId);
      }
      reviewForProposal.set(origin.proposalId, review.reviewId);
      reviews.set(review.reviewId, structuredClone(review));
      return structuredClone(review);
    },
    commit(reviewId: string) {
      const existing = commits.get(reviewId);
      if (existing) return existing;
      const review = reviews.get(reviewId);
      if (!review) return Promise.reject(botSetupFailure('BOT_SETUP_REVIEW_UNAVAILABLE', 404));
      const operation = (async () => {
        await currentDefinition(review.proposal);
        const result = await config.createDefinition(review.definition, review.expectedRevision);
        for (const projectId of Object.keys(review.definition.projects)) onCreated(projectId);
        return { bot: review.definition, revision: result.revision };
      })();
      commits.set(reviewId, operation);
      void operation.catch(() => { commits.delete(reviewId); });
      return operation;
    },
  };
}
