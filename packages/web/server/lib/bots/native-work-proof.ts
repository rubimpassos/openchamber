import { sameTransferSource } from '../spaces/transfer-bundle.js';
import type { BotDefinition } from './config.js';
import { createIsolatedProofExecutor } from './isolated-proof.js';
import type { IsolatedSpacesHost } from './isolated-stages.types.js';
import type { NativeWorkCorrectionAdmission, NativeWorkCorrectionCurrent, NativeWorkCorrectionOperation } from './native-work-correction.js';
import type { NativeWorkCorrectionBackend, NativeWorkCorrectionCapture } from './native-work-correction-backend.js';
import type { NativeCheckoutOwner } from './production-worktree-contracts.js';
import { BotServiceError, text } from './services/contracts.js';

type Current = NativeWorkCorrectionCurrent & {
  readonly proof: BotDefinition['proof'];
};
export type NativeWorkProofAdmission = Omit<NativeWorkCorrectionAdmission, 'withCurrent'> & {
  readonly withCurrent: <Result>(sessionId: string, operation: (current: Current) => Promise<Result>) => Promise<Result>;
};
type SpacesHost = {
  readonly journey: Pick<IsolatedSpacesHost['journey'], 'listSpaces'>;
  readonly manager: Pick<IsolatedSpacesHost['manager'], 'verify' | 'exec'>;
};
type ExecutedProof = Awaited<ReturnType<ReturnType<typeof createIsolatedProofExecutor>>>;
type Proof = ExecutedProof | { readonly status: 'absent'; readonly reason: string };
export type NativeWorkProofOperation = (sessionId: string) => Promise<Awaited<ReturnType<NativeWorkCorrectionOperation>> & {
  readonly execution: { readonly spaceId: string; readonly directory: string };
  readonly configuration: Readonly<NonNullable<BotDefinition['proof']>> | null;
  readonly proof: Proof;
}>;
export type NativeWorkProofCapture = {
  readonly capture: NativeWorkCorrectionCapture;
  readonly configuration: Readonly<NonNullable<BotDefinition['proof']>> | null;
  readonly providerID: string;
};
type LocalOptions = {
  readonly admission: NativeWorkProofAdmission;
  readonly checkouts: Pick<NativeCheckoutOwner, 'resolve' | 'inspect'>;
  readonly captureCurrent?: never;
  readonly backend?: never;
};
type SplitOptions = {
  readonly captureCurrent: (sessionId: string) => Promise<NativeWorkProofCapture>;
  readonly backend: Pick<NativeWorkCorrectionBackend, 'inspect'>;
  readonly admission?: never;
  readonly checkouts?: never;
};
type Options = (LocalOptions | SplitOptions) & {
  readonly correct: NativeWorkCorrectionOperation;
  readonly getSpacesHost: () => SpacesHost | null;
};

function refuse(code: string): never {
  throw new BotServiceError(code, 'Native work proof is unavailable. No host proof or publication was authorized.');
}

function localProofPort(options: LocalOptions): SplitOptions {
  const captureCurrent = (sessionId: string) => options.admission.withCurrent(sessionId, async ({ local, bot, work, placement, proof }) => {
    if (!local) refuse('BOT_NATIVE_PROOF_UNAVAILABLE');
    const access = bot.projects[work.projectId];
    if (!bot.enabled || !Object.hasOwn(bot.projects, work.projectId) || access !== 'pr' && access !== 'merge') {
      refuse('BOT_PROJECT_ACCESS_REQUIRED');
    }
    if (work.role !== 'work' || work.sessionId !== sessionId || !work.space || work.space.rootSessionId !== sessionId
      || bot.id !== work.botId || placement.state !== 'ready' || placement.source.kind !== 'native-bot-checkout'
      || placement.rootSessionId !== sessionId || placement.botId !== work.botId || placement.projectId !== work.projectId
      || placement.hostDirectory !== work.space.hostDirectory || placement.capture.spaceId !== work.space.spaceId
      || placement.capture.directory !== work.directory || !placement.sourceDirectory
      || placement.sourceDirectory === placement.hostDirectory
      || !sameTransferSource(placement.source, { kind: 'native-bot-checkout', projectDirectory: placement.hostDirectory,
        projectId: work.projectId, botId: work.botId, sessionId })) refuse('BOT_WORK_SCOPE_MISMATCH');
    return structuredClone({ work, placement, configuration: proof ?? null, providerID: placement.providerID,
      capture: {
        project: { id: work.projectId, path: placement.hostDirectory },
        owner: { kind: 'native-session' as const, botId: placement.botId, sessionId },
        sourceDirectory: placement.sourceDirectory, spacePath: placement.capture.directory,
        association: { spaceId: placement.capture.spaceId, source: placement.source },
      } });
  });
  return { captureCurrent, backend: { inspect: async (capture, assertCurrent) => {
    const request = { project: capture.project, owner: capture.owner };
    const checkout = await options.checkouts.resolve(request);
    if (!checkout || checkout.directory !== capture.sourceDirectory) refuse('BOT_WORK_SCOPE_MISMATCH');
    return options.checkouts.inspect(request, { readSettings: options.admission.readSettings, assertCurrent });
  } } };
}

export function createNativeWorkProof(options: Options): NativeWorkProofOperation {
  const port = options.backend ? options : localProofPort(options);
  const captureCurrent = async (sessionId: string) => structuredClone(await port.captureCurrent(sessionId));
  return async (input) => {
    const sessionId = text.parse(input);
    const correction = await options.correct(sessionId);
    const captured = await captureCurrent(sessionId);
    const { capture, configuration, providerID } = captured;
    const execution = { spaceId: capture.association.spaceId, directory: capture.spacePath };
    if (correction.association.spaceId !== capture.association.spaceId
      || !sameTransferSource(correction.association.source, capture.association.source)) refuse('BOT_WORK_SCOPE_MISMATCH');
    const assertCurrent = async () => {
      if (JSON.stringify(await captureCurrent(sessionId)) !== JSON.stringify(captured)) refuse('BOT_NATIVE_PROOF_CHANGED');
    };
    const inspect = async () => {
      const snapshot = await port.backend.inspect(capture, assertCurrent);
      if (snapshot.headSha !== correction.resultSha || JSON.stringify(snapshot) !== JSON.stringify(correction.snapshot)) {
        refuse('BOT_GIT_HEAD_CHANGED');
      }
      return snapshot;
    };
    const admitSpace = async () => {
      const host = options.getSpacesHost();
      if (!host) refuse('BOT_ISOLATION_UNAVAILABLE');
      const space = (await host.journey.listSpaces({ access: true })).find((entry) => entry.id === execution.spaceId);
      if (!space || space.projectDirectory !== capture.project.path || space.directory !== execution.directory
        || space.purpose !== 'general') refuse('BOT_WORK_SCOPE_MISMATCH');
      if (space.state !== 'running' || space.access !== 'granted' || space.accessFailures.length
        || space.damaged || space.damage || space.failure
        || !space.grants.some((grant) => 'provider' in grant && grant.provider === providerID)) {
        refuse('BOT_WORK_SPACE_UNAVAILABLE');
      }
      if ((await host.manager.verify(execution.spaceId)).length) refuse('BOT_WORK_SPACE_UNVERIFIED');
      await assertCurrent();
      return host;
    };
    const snapshot = await inspect();
    const { testSha, fixSha, testFiles } = snapshot;
    let proof: Proof = { status: 'absent', reason: 'No server proof command configured' };
    if (configuration) {
      if (!testSha || !fixSha || !testFiles?.length || testSha === fixSha) {
        proof = { status: 'absent', reason: 'The server did not observe separate regression and fix commits with test files' };
      } else {
        if (fixSha !== correction.resultSha) refuse('BOT_GIT_HEAD_CHANGED');
        const host = await admitSpace();
        proof = await createIsolatedProofExecutor(host.manager)(execution, {
          testSha, fixSha, command: configuration.command, args: configuration.args,
        });
        const args = configuration.args.flatMap((argument) => argument === '{files}' ? testFiles : [argument]);
        if (JSON.stringify(proof.args) !== JSON.stringify(args)) refuse('BOT_ISOLATED_PROOF_MISMATCH');
        await inspect();
        await admitSpace();
      }
    }
    return { ...correction, execution, configuration, proof };
  };
}
