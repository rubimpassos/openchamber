import { createSessionGoal } from '../session-goal/create.js';
import type { CreateSessionGoalInput } from '../session-goal/create.js';

export type QueuedSessionGoalPreparation = {
  readonly sessionID: string;
  readonly directory: string;
  readonly objective: string;
  readonly tokenBudget: number | null;
  readonly providerID: string | undefined;
  readonly modelID: string | undefined;
};

export type PrepareQueuedSessionGoal = (input: QueuedSessionGoalPreparation) => Promise<void>;

export async function prepareQueuedSessionGoal(
  input: QueuedSessionGoalPreparation,
  options: {
    readonly prepareSessionGoal: PrepareQueuedSessionGoal | undefined;
    readonly persistSessionGoal: CreateSessionGoalInput['persistSessionGoal'];
    readonly onWarning: NonNullable<CreateSessionGoalInput['onWarning']>;
  },
) {
  if (options.prepareSessionGoal) {
    await options.prepareSessionGoal(input);
    return;
  }
  const goal: CreateSessionGoalInput = {
    ...input,
    onWarning: options.onWarning,
  };
  if (options.persistSessionGoal !== undefined) goal.persistSessionGoal = options.persistSessionGoal;
  await createSessionGoal(goal);
}
