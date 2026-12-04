import { createSmallModelBackend, SmallModelAdmissionRefusedError } from '../small-model/index.js';
import type { GenerationOptions, SmallModelGenerationAdmission, SmallModelGenerationAttempt } from '../small-model/contracts.js';
import { botInputDigest } from './effect-owner.js';
import { BotServiceError, opaqueId, text } from './services/contracts.js';
import type { createBotWorkGoalAuthority, BotWorkGoal, BotWorkGoalAttempt, BotWorkGoalOutcome } from './work-goal-authority.js';
import type { BotWorkQueueTarget } from './work-queue.js';

type Binding = {
  readonly target: BotWorkQueueTarget;
  readonly goal: BotWorkGoal;
};
type Operation = Binding & {
  readonly requestId: string;
  readonly kind: Exclude<BotWorkGoalAttempt['kind'], 'continuation' | 'queued'>;
};
type Options = {
  readonly operation: Operation;
  readonly authority: ReturnType<typeof createBotWorkGoalAuthority>;
  readonly readCurrent: () => Promise<Binding | null>;
  readonly backend: Pick<Parameters<typeof createSmallModelBackend>[0], 'client' | 'readSettings' | 'readModelInfos'>;
  readonly onReturned?: (result: {
    readonly attempt: BotWorkGoalAttempt; readonly text: string; readonly source: SmallModelGenerationAttempt['source'];
  }) => Promise<void>;
};

export function createBotWorkGoalInference({ operation, authority, readCurrent, backend, onReturned }: Options) {
  const { target, goal, kind } = structuredClone(operation);
  const requestId = opaqueId.parse(operation.requestId);
  const bound = botInputDigest({ target, goal });
  const assertCurrent = async (context: SmallModelGenerationAttempt) => {
    const current = await readCurrent();
    if (!current || botInputDigest(current) !== bound
      || context.directory !== target.capture.directory || context.sessionID !== target.sessionId
      || context.providerID !== target.capture.providerID) {
      throw new BotServiceError('BOT_WORK_GOAL_INFERENCE_CHANGED', 'The current private goal inference binding is unavailable.');
    }
  };
  const admitGeneration: SmallModelGenerationAdmission = async (context) => {
    let attempt: BotWorkGoalAttempt;
    try {
      await assertCurrent(context);
      attempt = {
        goal, kind, attemptId: botInputDigest({ requestId, attempt: context.attempt }),
        providerID: text.parse(context.providerID), modelID: text.parse(context.modelID),
        inputDigest: botInputDigest({
          target, goal, kind, requestId, prompt: context.prompt,
          providerID: context.providerID, modelID: context.modelID, variant: context.variant ?? null,
          source: context.source, sessionID: context.sessionID, directory: context.directory,
          attempt: context.attempt, catalogAttempt: context.catalogAttempt, structuredOutputAttempt: context.structuredOutputAttempt,
        }),
      };
      const claim = await authority.claim(target, attempt);
      switch (claim.kind) {
        case 'claimed': break;
        case 'pending':
        case 'settled':
          throw new BotServiceError('BOT_WORK_GOAL_INFERENCE_REPLAY', 'A retained inference attempt cannot execute again.');
        default: claim satisfies never;
      }
    } catch (cause) {
      throw new SmallModelAdmissionRefusedError(context, { cause });
    }
    const settle = async (outcome: BotWorkGoalOutcome) => {
      try {
        await authority.settle(target, { attempt, outcome });
      } catch (cause) {
        throw new SmallModelAdmissionRefusedError(context, { cause });
      }
    };
    return {
      kind: 'admitted',
      dispatch: async (submit) => {
        try {
          await assertCurrent(context);
        } catch (cause) {
          await settle({ kind: 'known-unsent', code: 'BOT_WORK_GOAL_INFERENCE_CHANGED' });
          throw new SmallModelAdmissionRefusedError(context, { cause });
        }
        const result = await submit();
        switch (result.kind) {
          case 'known-unsent':
            await settle({ kind: 'known-unsent', code: 'BOT_WORK_GOAL_INFERENCE_CANCELLED' });
            break;
          case 'returned':
            try {
              await onReturned?.({ attempt, text: result.text, source: context.source });
            } catch (cause) {
              throw new SmallModelAdmissionRefusedError(context, { cause });
            }
            await settle({ kind: 'submitted', receipt: { id: attempt.attemptId } });
            break;
          case 'uncertain':
            await settle({ kind: 'uncertain', code: 'BOT_WORK_GOAL_INFERENCE_UNCERTAIN' });
            break;
          default: result satisfies never;
        }
        return result;
      },
    };
  };
  const captured = createSmallModelBackend({ ...backend, directory: target.capture.directory, admitGeneration });
  return {
    describeSmallModel: captured.describeSmallModel,
    generateSmallModelText: (options: GenerationOptions) => captured.generateSmallModelText({
      ...options, sessionID: options.sessionID ?? target.sessionId,
    }),
  };
}
