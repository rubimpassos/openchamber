import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { scanPermissions } from '../suggested-tasks/runtime.js';
import { OPERATOR_CHILD_DENIED_RULES } from '../openchamber-sessions/create-session.js';
import { OpenChamberControlError } from '../openchamber-control/error.js';
import type { BotControlRequest, SessionCreationOptions } from '../openchamber-control/bot-control.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { createOpenCodeClient } from '../openchamber-sessions/opencode-client.js';
import { isAutoModel } from '../routing/defaults.js';
import type { BotMainRequest } from '../agent-server/bot-service-main-contract.js';
import type { BotDefinition } from './config.js';
import { BOT_CHECKPOINT_TOOL } from './tool.js';
import type { createBotAdapterState } from './adapter-state.js';
import type { BotWorkSessionBinding, createBotWorkSessions } from './work-sessions.js';

type Binding = BotWorkSessionBinding;
type Place = NonNullable<SessionCreationOptions['place']>;
type Creation = { -readonly [Key in keyof Omit<SessionCreationOptions, 'place'>]: SessionCreationOptions[Key] }
  & Required<Pick<SessionCreationOptions, 'allocation' | 'onSessionCreated'>> & {
    place?: (input: Parameters<Place>[0]) => Promise<Awaited<ReturnType<Place>> & {
      readonly fetchImpl: NonNullable<Parameters<typeof createOpenCodeClient>[0]['fetchImpl']>;
    }>;
  };
type BotWorkProjectAdmission = (botId: string, projectId: string) => Promise<{
  readonly project: { readonly id: string; readonly path: string }; readonly bot: BotDefinition;
}>;
type Owners = {
  readonly options: Pick<Parameters<typeof createBotWorkSessions>[0], 'spacePlacement' | 'separated'>;
  readonly records: ReturnType<typeof createBotAdapterState<Binding>>;
  readonly onSessionCreated: (binding: Binding, bot: BotDefinition) => Promise<void>;
  readonly canCheckpoint: (binding: Binding) => Promise<boolean>;
};
const text = z.string().trim().min(1);
const createSchema = z.object({
  action: z.literal('session.create').optional(),
  projectId: text.optional(), prompt: text.max(100_000), title: text.max(500).optional(),
  model: text.optional(), agent: text.optional(), variant: text.optional(),
  returnResult: z.literal(true).default(true), ownWork: z.boolean().optional(),
}).strict();
function refuse(code: string, message = 'This Bot session cannot control that work.', status = 403): never {
  throw new OpenChamberControlError(message, status, { code });
}
export const botWorkPermissions = (auxiliary: boolean, canEditInSpace = false, botTool?: 'general' | 'checkpoint') => [
  ...scanPermissions(false),
  { action: 'openchamber', resource: '*', effect: 'allow' as const },
  { action: 'openchamber_render', resource: '*', effect: 'allow' as const },
  ...(!auxiliary && botTool ? [{ action: { general: 'openchamber_bot', checkpoint: BOT_CHECKPOINT_TOOL }[botTool], resource: '*', effect: 'allow' as const }] : []),
  ...(canEditInSpace ? [{ action: 'edit', resource: '*', effect: 'allow' as const },
    { action: 'apply_patch', resource: '*', effect: 'allow' as const }] : []),
  ...(auxiliary ? OPERATOR_CHILD_DENIED_RULES : [{ action: 'question', resource: '*', effect: 'allow' as const }]),
];

export function createBotWorkSessionPreparation({ options, records, onSessionCreated, canCheckpoint }: Owners) {
  return async (request: BotControlRequest, scope: {
    readonly botId: string; readonly caller: Binding | null; readonly authorizeProject: BotWorkProjectAdmission;
    readonly main?: BotMainRequest;
  }) => {
    const { botId, caller, authorizeProject, main: splitMain } = scope;
    const parsed = createSchema.safeParse(request.input);
    if (!parsed.success) refuse('BOT_WORK_INPUT_INVALID', 'Use a projectId and prompt, with optional title and selection. Work roots return their result; auxiliaries also require ownWork: true.', 400);
    const { action: _action, ...input } = parsed.data;
    const parentSessionId = request.callerSessionId;
    if (!parentSessionId) refuse('BOT_WORK_SCOPE_MISMATCH');
    if (caller?.role === 'auxiliary' || (caller ? input.ownWork !== true : input.ownWork === true)) refuse('BOT_WORK_DELEGATION_REFUSED');
    const projectId = input.projectId ?? caller?.projectId;
    if (!projectId || caller && projectId !== caller.projectId) refuse('BOT_PROJECT_ACCESS_REQUIRED');
    const { project, bot } = await authorizeProject(botId, projectId);
    const mainSessionId = caller?.mainSessionId ?? parentSessionId;
    const auxiliary = caller !== null;
    const sessionId = `ses_${randomUUID().replaceAll('-', '')}`;
    const spacePlacement = options.spacePlacement;
    const placed = Boolean(caller?.space || bot.isolated);
    let space: Binding['space'];
    let executionDirectory = project.path;
    const canEditInSpace = placed && (bot.projects[projectId] === 'pr' || bot.projects[projectId] === 'merge');
    const permissionRules = botWorkPermissions(auxiliary, canEditInSpace, canEditInSpace && !options.separated ? 'general' : undefined);
    const creation: Creation = {
        allocation: { sessionId, beforeCreate: async (directory: string) => {
          if (directory !== executionDirectory || placed !== Boolean(space)) refuse('BOT_WORK_SCOPE_MISMATCH');
          const current = await authorizeProject(botId, projectId);
          if (current.project.path !== project.path || (current.bot.isolated && !space)) refuse('BOT_WORK_SCOPE_MISMATCH');
          if (canEditInSpace && current.bot.projects[projectId] !== 'pr' && current.bot.projects[projectId] !== 'merge') refuse('BOT_PROJECT_ACCESS_REQUIRED');
          await records.own({ sessionId }, async () => {
            const binding: Binding = { sessionId, directory, botId, projectId, mainSessionId,
              parentSessionId, role: auxiliary ? 'auxiliary' : 'work' };
            if (space) binding.space = space;
            const previous = await records.read({ sessionId });
            if (previous && digestMutationInput(previous) !== digestMutationInput(binding)) refuse('BOT_WORK_SCOPE_MISMATCH');
            if (!previous) await records.write({ sessionId }, binding);
            if (await canCheckpoint(binding)) permissionRules.push({ action: BOT_CHECKPOINT_TOOL, resource: '*', effect: 'allow' });
          });
        } },
        permissions: permissionRules,
        onSessionCreated: async (created) => {
          if (created.sessionId !== sessionId || created.directory !== executionDirectory) refuse('BOT_WORK_SCOPE_MISMATCH');
          const current = await authorizeProject(botId, projectId);
          if (current.project.path !== project.path || (current.bot.isolated && !space)) refuse('BOT_WORK_SCOPE_MISMATCH');
          const binding: Binding = { sessionId, directory: executionDirectory, botId, projectId,
            mainSessionId, parentSessionId, role: auxiliary ? 'auxiliary' : 'work' };
          if (space) binding.space = space;
          await onSessionCreated(binding, current.bot);
        },
    };
    if (placed && spacePlacement) {
      creation.place = async ({ directory, selection }) => {
          if (directory !== project.path || !selection.model || isAutoModel(selection.model)) {
            refuse('BOT_WORK_SCOPE_MISMATCH', 'Choose a specific model approved for this Bot Space.', 400);
          }
          const current = await authorizeProject(botId, projectId);
          if (current.project.path !== directory) refuse('BOT_WORK_SCOPE_MISMATCH');
          const access = current.bot.projects[projectId];
          const scope = { rootSessionId: caller?.space?.rootSessionId ?? sessionId, botId, projectId, hostDirectory: directory };
          const placementRequest: Parameters<typeof spacePlacement.ensure>[0] = {
            ...scope, name: input.title ?? bot.name,
            source: { kind: 'project', directory }, access,
            assertCurrent: async () => {
              const latest = await authorizeProject(botId, projectId);
              if (latest.project.path !== directory) refuse('BOT_WORK_SCOPE_MISMATCH');
              if ((access === 'pr' || access === 'merge')
                && latest.bot.projects[projectId] !== 'pr' && latest.bot.projects[projectId] !== 'merge') refuse('BOT_PROJECT_ACCESS_REQUIRED');
            },
            selection: selection.model, space: current.bot.space,
          };
          const placement = caller?.space ? await spacePlacement.reuse(scope)
            : await spacePlacement.ensure(splitMain ? { ...placementRequest, main: splitMain } : placementRequest);
          if (placement.state !== 'ready') refuse('BOT_WORK_PLACEMENT_UNAVAILABLE', 'The captured Space is not ready.', 503);
          if (placement.binding.providerID !== selection.model.providerID
            || caller?.space && (placement.binding.capture.spaceId !== caller.space.spaceId
              || placement.binding.capture.directory !== caller.directory)) refuse('BOT_WORK_SCOPE_MISMATCH');
          const { spaceId, directory: placedDirectory } = placement.binding.capture;
          space = { rootSessionId: scope.rootSessionId, spaceId, hostDirectory: directory };
          executionDirectory = placedDirectory;
          return {
            directory: placedDirectory, initialMessageId: `msg_${sessionId.slice(4)}`,
            client: createOpenCodeClient({ baseUrl: 'http://space.invalid', directory: placedDirectory, fetchImpl: placement.fetchImpl }),
            fetchImpl: placement.fetchImpl,
          };
      };
    }
    if (!auxiliary) {
      creation.metadata = { openchamber: {
          lead: { at: Date.now() },
          automation: { source: 'bot', role: 'work', botId, projectId, mainSessionId },
      } };
    }
    return { input: { ...input, projectId, ownWork: auxiliary }, creation };
  };
}
