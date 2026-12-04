import type { ReadTransferProjectSettings } from '../agent-server/registered-transfer-project.js';
import type { BotDefinition } from './config.js';
import type { NativeCheckoutOwner, NativeCheckoutRequest, NativePublication, NativePublicationAdmission,
  NativePublicationIdentity, NativePublicationScope } from './production-worktree-contracts.js';
import { defaultBranch, remoteHead } from './production-worktree-publication.js';
import type { createBotServiceContext } from './service-context.js';
import { BotServiceError, branch, text } from './services/contracts.js';
import type { BotWorkSessionBinding } from './work-sessions.js';

export type NativeWorkPublicationCurrent = {
  readonly local: boolean;
  readonly bot: BotDefinition;
  readonly work: BotWorkSessionBinding;
};
export type NativeWorkPublicationAdmission = {
  readonly readSettings: ReadTransferProjectSettings;
  readonly withCurrent: <Result>(sessionId: string,
    operation: (current: NativeWorkPublicationCurrent) => Promise<Result>) => Promise<Result>;
  readonly assertHistory: (current: NativeWorkPublicationCurrent,
    scope: NativePublicationScope, identity: NativePublicationIdentity) => Promise<void>;
};
type Options = {
  readonly context: Pick<ReturnType<typeof createBotServiceContext>, 'github'>;
  readonly checkouts: Pick<NativeCheckoutOwner, 'bindPublication' | 'readPublication'>;
  readonly admission: NativeWorkPublicationAdmission;
};
function refuse(code: string): never {
  throw new BotServiceError(code, 'Current private work ownership and publication admission are required.');
}

export function createNativeWorkPublicationReservation({ context, checkouts, admission }: Options) {
  const currentRequest = (sessionId: string, current: NativeWorkPublicationCurrent): NativeCheckoutRequest => {
    const { local, bot, work } = current;
    if (!local) refuse('BOT_NATIVE_PUBLICATION_UNAVAILABLE');
    const access = bot.projects[work.projectId];
    if (!bot.enabled || !Object.hasOwn(bot.projects, work.projectId) || access !== 'pr' && access !== 'merge') {
      refuse('BOT_PROJECT_ACCESS_REQUIRED');
    }
    if (work.role !== 'work' || work.sessionId !== sessionId || bot.id !== work.botId
      || work.space && work.space.rootSessionId !== sessionId) refuse('BOT_WORK_SCOPE_MISMATCH');
    return {
      project: { id: work.projectId, path: work.space?.hostDirectory ?? work.directory },
      owner: { kind: 'native-session', botId: work.botId, sessionId },
    };
  };
  const reservationAdmission = (request: NativeCheckoutRequest): NativePublicationAdmission => ({
    readSettings: admission.readSettings,
    assertCurrent: (scope) => admission.withCurrent(request.owner.sessionId, async (current) => {
      const latest = currentRequest(request.owner.sessionId, current);
      if (JSON.stringify(latest) !== JSON.stringify(request)
        || scope.checkout.owner.botId !== request.owner.botId
        || scope.checkout.owner.sessionId !== request.owner.sessionId
        || scope.checkout.projectId !== request.project.id
        || scope.checkout.projectPath !== request.project.path) refuse('BOT_WORK_SCOPE_MISMATCH');
      const { binding } = await context.github({ project: request.project, bot: current.bot });
      await admission.assertHistory(current, scope, binding);
      return binding;
    }),
    readDefaultBranch: async (identity) => {
      const { binding, credential } = await context.github({ project: request.project, binding: identity });
      return defaultBranch(credential, binding.target);
    },
    readRemoteBranch: async (identity, name) => {
      const { binding, credential } = await context.github({ project: request.project, binding: identity });
      const headSha = await remoteHead(credential, binding.target, name, true);
      return headSha === null ? { kind: 'missing' } : { kind: 'present', headSha };
    },
  });
  const requestFor = (sessionId: string) =>
    admission.withCurrent(sessionId, async (current) => currentRequest(sessionId, current));
  return Object.freeze({
    async bindPublication(sessionId: string, candidate: string): Promise<{ readonly publicationBranch: string }> {
      const name = branch.parse(candidate);
      const request = await requestFor(text.parse(sessionId));
      return checkouts.bindPublication({ ...request, branch: name }, reservationAdmission(request));
    },
    async readPublication(sessionId: string): Promise<NativePublication | null> {
      const request = await requestFor(text.parse(sessionId));
      const publication = await checkouts.readPublication(request, reservationAdmission(request));
      if (!publication) return null;
      const { identityId, identityRevision, target, publicationBranch } = publication;
      return { identityId, identityRevision, target, publicationBranch };
    },
  });
}
