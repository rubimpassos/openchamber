import { GOAL_MISSION_INSTRUCTIONS, GOAL_REPORT_INSTRUCTIONS } from './audit.js';
import { GOAL_OBJECTIVE_CHAR_LIMIT, writeObjective } from './objectives.js';
import { SmallModelAdmissionRefusedError } from '../small-model/generation.js';
import { isFunction } from '../shared/guards.js';
import type { generateSmallModelText } from '../small-model/index.js';

export class GoalPreparationRefusedError extends Error {
  override readonly name = 'GoalPreparationRefusedError';
  constructor(options: ErrorOptions) {
    super('Goal preparation was refused by its application owner', options);
  }
}

export interface CreatedSessionGoal {
  id: string;
  objective: string;
  objectiveFile: boolean;
  status: 'active';
  tokenBudget: number | null;
  tokensUsed: number;
  turnsUsed: number;
  blockedStreak: number;
  note: string;
  statusReason: string;
  lastAccountedMessageID: string;
  createdAt: number;
  updatedAt: number;
}

export interface CreateSessionGoalInput {
  baseUrl?: string;
  authHeaders?: HeadersInit;
  sessionID: string;
  directory: string;
  objective: unknown;
  tokenBudget?: number | null | undefined;
  providerID?: unknown;
  modelID?: unknown;
  onWarning?: (message: string, cause: unknown) => void;
  persistSessionGoal?: ((sessionID: string, directory: string, goal: CreatedSessionGoal) => void) | null;
}

interface GoalPreparationDependencies {
  readonly identity?: { readonly id: string; readonly createdAt: number };
  readonly generateSmallModelText: typeof generateSmallModelText;
  readonly writeObjective: typeof writeObjective;
  readonly persistSessionGoal: NonNullable<CreateSessionGoalInput['persistSessionGoal']>;
}

const hasMessage = (value: unknown): value is { message?: unknown } => value != null;

const TRIM_MARKER = '\n\n[… objective trimmed for the auditor — the full prompt was delivered in the chat message …]\n\n';

export const buildGoalIntroText = (tokenBudget: number | null | undefined) => {
  const budgetLine = tokenBudget
    ? ` A token budget of ${tokenBudget} tokens applies to this goal.`
    : '';
  return '<system-reminder>\n'
    + 'Goal mode is active for this session. The user message above defines the goal objective.'
    + budgetLine
    + `\n\n${GOAL_MISSION_INSTRUCTIONS}`
    + `\n\n${GOAL_REPORT_INSTRUCTIONS}`
    + '\n</system-reminder>';
};

const fitObjective = async ({ objective, directory, sessionID, providerID, modelID, warn }: {
  objective: string;
  directory: string;
  sessionID: string;
  providerID: unknown;
  modelID: unknown;
  warn: (message: string, cause: unknown) => void;
}, generate: typeof generateSmallModelText) => {
  if (objective.length <= GOAL_OBJECTIVE_CHAR_LIMIT) return objective;

  let distilled = null;
  try {
    const generated = await generate({
      prompt: objective,
      system: [
        'You distill a large task description into the COMPLETION CRITERIA a progress auditor will judge against.',
        'Return ONLY the criteria text — no preamble, no headers, no markdown fences.',
        'Capture: the end goals, what must exist and work when the task is fully done, and how each major part is verified. Omit implementation steps.',
        'Preserve verbatim any file paths, commands, and identifiers that define the task.',
        'Stay under 4000 characters.',
        'Write in the same language as the task text.',
      ].join('\n'),
      directory,
      sessionID,
      preferredProviderID: providerID,
      preferredModelID: modelID,
    });
    distilled = generated?.text.trim() ?? null;
  } catch (error) {
    if (error instanceof SmallModelAdmissionRefusedError || error instanceof GoalPreparationRefusedError) throw error;
    warn('goal objective distillation failed', error);
  }

  if (distilled) return distilled.slice(0, GOAL_OBJECTIVE_CHAR_LIMIT);
  const half = Math.max(0, Math.floor((GOAL_OBJECTIVE_CHAR_LIMIT - TRIM_MARKER.length) / 2));
  return `${objective.slice(0, half)}${TRIM_MARKER}${objective.slice(-half)}`;
};

export const createSessionGoal = async ({
  baseUrl,
  authHeaders,
  sessionID,
  directory,
  objective,
  tokenBudget = null,
  providerID,
  modelID,
  onWarning,
  persistSessionGoal,
}: CreateSessionGoalInput, preparation?: GoalPreparationDependencies) => {
  if (preparation && (
    !isFunction(preparation.generateSmallModelText)
    || !isFunction(preparation.writeObjective)
    || !isFunction(preparation.persistSessionGoal)
  )) throw new TypeError('goal preparation needs captured generation, objective storage and metadata persistence');
  const generate: typeof generateSmallModelText = preparation
    ? preparation.generateSmallModelText
    : async (options) => (await import('../small-model/index.js')).generateSmallModelText(options);
  const storeObjective = preparation ? preparation.writeObjective : writeObjective;
  const persistGoal = preparation ? preparation.persistSessionGoal : persistSessionGoal;
  const warn = (message: string, cause: unknown) => {
    if (onWarning) {
      onWarning(message, cause);
      return;
    }
    console.warn(`[session-goal] ${message}:`, (hasMessage(cause) ? cause.message : undefined) || cause);
  };
  const objectiveText = await fitObjective({
    objective: String(objective ?? '').trim(),
    directory,
    sessionID,
    providerID,
    modelID,
    warn,
  }, generate);
  if (!objectiveText) throw new Error('goal objective is required');

  let objectiveFile = false;
  try {
    await storeObjective(sessionID, objectiveText);
    objectiveFile = true;
  } catch (error) {
    if (error instanceof SmallModelAdmissionRefusedError || error instanceof GoalPreparationRefusedError) throw error;
    warn('goal objective file write failed, falling back to inline', error);
  }

  const now = preparation?.identity?.createdAt ?? Date.now();
  const goal: CreatedSessionGoal = {
    id: preparation?.identity?.id ?? `${now.toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    objective: objectiveFile ? '' : objectiveText.slice(0, GOAL_OBJECTIVE_CHAR_LIMIT),
    objectiveFile,
    status: 'active',
    tokenBudget: tokenBudget || null,
    tokensUsed: 0,
    turnsUsed: 0,
    blockedStreak: 0,
    note: '',
    statusReason: '',
    lastAccountedMessageID: '',
    createdAt: now,
    updatedAt: now,
  };
  void baseUrl;
  void authHeaders;
  if (!persistGoal) {
    throw new Error('goal mode needs a session metadata store to save the goal in');
  }
  await persistGoal(sessionID, directory, goal);
  return goal;
};
