import { z } from 'zod';
import { createBotMainSessions } from './main-sessions.js';
import { createBotWorkSessions } from './work-sessions.js';
import { createSplitBotHost } from './host-split.js';
import type { SplitBotHostPorts } from './host-split.js';
import { conversationSelectionSchema } from './conversation-contract.js';
import { createBotWorkSpacePlacement } from './work-space-placement.js';
import { createNativeCheckoutOwner } from './production-worktree-owner.js';
import { createNativeWorkCorrection } from './native-work-correction.js';
import type { NativeWorkCheckpointExport, NativeWorkCheckpointOperation, NativeWorkCorrectionOperation } from './native-work-correction.js';
import { createSplitNativeWorkCorrectionBackend } from './native-work-correction-split.js';
import { createAgentSnapshotReader } from '../spaces/agent-code-transfer.js';
import { createNativeArtifactOriginAuthority } from './native-artifacts-authority.js';
import { createNativeArtifactHost } from './native-artifacts-host.js';
import { nativeArtifactAdmissionReceipt } from './native-artifacts-contract.js';
import type { NativeArtifactOrigin } from './native-artifacts-contract.js';
import { createNativeWorkProof } from './native-work-proof.js';
import type { NativeWorkProofOperation } from './native-work-proof.js';
import { BotServiceError } from './services/contracts.js';
import type { HostOptions, HostStages } from './host-contracts.js';
import type { BotDefinition } from './config.js';
import type { createBotsRuntime } from './runtime.js';

type Options = Pick<HostOptions, 'dataDir' | 'chatsDir' | 'clientFor' | 'resolveProject' | 'listProjects'> & {
  readonly getSpacesHost?: HostOptions['getSpacesHost'];
  readonly knowledge: HostOptions['sessionKnowledgeRuntime'];
  readonly separated: boolean;
  readonly readBot: (botId: string) => Promise<BotDefinition>;
  readonly assertStarted: () => void;
  readonly select: HostStages['select'];
  readonly readLegacyWork: ReturnType<typeof createBotsRuntime>['botWork'];
  readonly takeOverAvailable: boolean;
  readonly splitMain?: SplitBotHostPorts | undefined;
};

export function createBotChatSessions(options: Options) {
  if (options.splitMain && !options.separated) throw new TypeError('Split Bot mains require separated execution.');
  let split: ReturnType<typeof createSplitBotHost> | null = null;
  let nativeArtifacts: ReturnType<typeof createNativeArtifactHost> | null = null;
  const splitOwner = () => {
    if (!split) throw new BotServiceError('BOT_MAIN_UNAVAILABLE', 'The split Bot owner is unavailable.', 'needs-you', 501);
    return split;
  };
  let main: ReturnType<typeof createBotMainSessions> | null = null;
  if (!options.separated && options.knowledge) {
    let location: Pick<Parameters<typeof createBotMainSessions>[0], 'dataDir' | 'chatsDir'> = { dataDir: options.dataDir };
    if (options.chatsDir) location = { ...location, chatsDir: options.chatsDir };
    main = createBotMainSessions({ ...location, clientFor: options.clientFor, knowledge: options.knowledge });
  }
  const nativeCheckouts = options.separated ? null : createNativeCheckoutOwner(options.dataDir);
  const spacePlacement = options.getSpacesHost ? createBotWorkSpacePlacement({
    dataDir: options.dataDir, getSpacesHost: options.getSpacesHost, nativeCheckouts: nativeCheckouts ?? (options.splitMain ? {
      create: (request) => splitOwner().nativeCheckouts.create(request),
      resolve: (request) => splitOwner().nativeCheckouts.resolve(request),
    } : undefined),
  }) : undefined;
  const work = createBotWorkSessions({
    dataDir: options.dataDir, clientFor: options.clientFor, separated: options.separated,
    readBot: options.readBot, resolveProject: options.resolveProject, listProjects: options.listProjects,
    assertStarted: () => { if (nativeArtifacts) nativeArtifacts.assertWorkStarted(); else options.assertStarted(); },
    spacePlacement,
    checkpoint: (sessionId, phase) => checkpointNativeWork(sessionId, phase),
    checkpointAvailable: () => Boolean(correction && options.getSpacesHost?.()?.journey.snapshotNativeCheckpoint),
    admitArtifactOrigin: (origin) => admitArtifactOrigin(origin),
    mainFor: async (sessionId) => {
      if (split) return split.mainFor(sessionId);
      const botId = await main?.botFor(sessionId);
      const session = botId ? await main?.read(botId) : null;
      return botId && session?.sessionId === sessionId ? { botId, directory: session.directory } : null;
    },
  });
  if (options.splitMain) split = createSplitBotHost({
    ...options.splitMain, dataDir: options.dataDir, work,
    readBot: options.readBot, listProjects: options.listProjects,
    select: async (projectId, bot) => conversationSelectionSchema.parse(await options.select(projectId, bot, 'investigation')),
  });
  const correctionUnavailable = (): never => {
    throw new BotServiceError('BOT_NATIVE_CORRECTION_UNAVAILABLE', 'Native work correction requires its local Space owner.', 'needs-you', 501);
  };
  const nativeAdmission = {
    readSettings: async () => ({ projects: await options.listProjects() }), withCurrent: work.withCorrectionAdmission,
  };
  const splitCorrectionBackend = options.splitMain && spacePlacement ? createSplitNativeWorkCorrectionBackend({
    upstream: options.splitMain.upstream, captureCurrent: work.captureCurrent,
    readSnapshot: createAgentSnapshotReader({ upstream: options.splitMain.upstream, dataDir: options.dataDir, place: null }),
  }) : null;
  const checkpointPort = async (sessionId: string) => {
    const snapshot = options.getSpacesHost?.()?.journey.snapshotNativeCheckpoint;
    if (!snapshot || !spacePlacement) {
      throw new BotServiceError('BOT_NATIVE_CHECKPOINT_UNAVAILABLE', 'Native checkpoints require their local Space owner.', 'needs-you', 501);
    }
    if (options.separated) {
      await work.captureCurrent(sessionId);
      return snapshot;
    }
    const binding = await work.withCorrectionAdmission(sessionId, async ({ placement }) => placement);
    const ready = await spacePlacement.reuse(binding);
    switch (ready.state) {
      case 'ready': return snapshot;
      case 'pending': throw new BotServiceError('BOT_WORK_SPACE_UNAVAILABLE', 'The captured Space is not ready.', 'needs-you', 503);
      case 'unavailable': throw new BotServiceError(ready.code, 'The captured Space is unavailable.', 'needs-you', 503);
      default: ready satisfies never; return correctionUnavailable();
    }
  };
  const exportCheckpoint: NativeWorkCheckpointExport = async ({ sourceDirectory, spaceId, spacePath, source, parentSha }) => {
    const snapshot = await checkpointPort(source.sessionId);
    return snapshot({ sourceDirectory, spaceId, spacePath, source, parent: parentSha });
  };
  const correction = nativeCheckouts ? createNativeWorkCorrection({
    dataDir: options.dataDir, checkouts: nativeCheckouts,
    admission: nativeAdmission,
    exportResult: (capture) => {
      const host = options.getSpacesHost?.();
      if (!host?.journey.exportNativeResult) return correctionUnavailable();
      return host.journey.exportNativeResult(capture);
    },
    exportCheckpoint,
  }) : splitCorrectionBackend ? createNativeWorkCorrection({
    dataDir: options.dataDir, backend: splitCorrectionBackend, exportCheckpoint,
  }) : null;
  const correctNativeWork: NativeWorkCorrectionOperation = correction ?? (async () => correctionUnavailable());
  const checkpointNativeWork: NativeWorkCheckpointOperation = async (sessionId, phase) => {
    if (!correction) return correctionUnavailable();
    await checkpointPort(sessionId);
    return correction.checkpoint(sessionId, phase);
  };
  const artifactAuthority = (sessionId: string) => {
    if (!spacePlacement) {
      throw new BotServiceError('BOT_NATIVE_ARTIFACT_ORIGIN_UNAVAILABLE', 'Native artifact origin admission requires its captured Space owner.', 'needs-you', 501);
    }
    return createNativeArtifactOriginAuthority({
      dataDir: options.dataDir, sessionId, work, placement: spacePlacement, readBot: options.readBot,
      admitMainSession: (id) => split?.admitMainSession(id) ?? Promise.resolve(null),
    });
  };
  const admitArtifactOrigin = async (origin: NativeArtifactOrigin) =>
    nativeArtifactAdmissionReceipt(await artifactAuthority(origin.sessionId).admit(origin));
  nativeArtifacts = spacePlacement && (!options.separated || split) ? createNativeArtifactHost({
    dataDir: options.dataDir, work, authorityFor: artifactAuthority,
    getSpacesHost: () => options.getSpacesHost?.() ?? null, assertStarted: options.assertStarted,
  }) : null;
  const proveNativeWork: NativeWorkProofOperation = nativeCheckouts ? createNativeWorkProof({
    correct: correctNativeWork, checkouts: nativeCheckouts, admission: nativeAdmission,
    getSpacesHost: () => options.getSpacesHost?.() ?? null,
  }) : splitCorrectionBackend ? createNativeWorkProof({
    correct: correctNativeWork, getSpacesHost: () => options.getSpacesHost?.() ?? null,
    captureCurrent: work.captureProofCurrent, backend: splitCorrectionBackend,
  }) : async () => {
    throw new BotServiceError('BOT_NATIVE_PROOF_UNAVAILABLE', 'Native work proof requires its local Space owner.', 'needs-you', 501);
  };
  return {
    main, work, split, nativeArtifacts, correctNativeWork, checkpointNativeWork, proveNativeWork,
    async chats(botId: string) {
      if (split) options.assertStarted();
      await options.readBot(botId);
      return { main: split ? await split.read(botId) : main ? await main.read(botId) : null, ...await options.readLegacyWork(botId),
        available: { mainChat: split !== null || main !== null, takeOver: options.takeOverAvailable } };
    },
    async ensureMain(botId: string) {
      options.assertStarted();
      const bot = await options.readBot(botId);
      if (split) return { session: await split.ensure(botId) };
      if (!main) throw Object.assign(new BotServiceError('BOT_MAIN_UNAVAILABLE', 'The bot main chat needs a local OpenCode.'), { statusCode: 501 });
      const session = await main.ensure(botId, async () => {
        const projectId = Object.keys(bot.projects)[0];
        if (!projectId) throw Object.assign(new BotServiceError('BOT_PROJECT_ACCESS_REQUIRED', 'Give the bot access to a project first.'), { statusCode: 409 });
        return { selection: z.object({ providerID: z.string(), modelID: z.string(), variant: z.string().optional(), agent: z.string().optional() })
          .parse(await options.select(projectId, bot, 'investigation')), title: bot.name };
      });
      return { session };
    },
  };
}
