import { z } from 'zod';
import { BotServiceError } from './services.js';

const id = z.string().trim().min(1).max(512);
export const botSetupIdentitySchema = z.object({
  id, revision: z.number().int().positive(),
  kind: z.enum(['github-account', 'github-app', 'jira-account', 'jira-service', 'jira-oauth', 'discord-app']),
  label: z.string().min(1).max(20_000),
}).strict();
export const botSetupInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  mission: z.string().trim().min(1).max(20_000),
  projects: z.array(z.object({ projectId: id, access: z.enum(['read', 'pr', 'merge']) }).strict()).min(1).max(20)
    .refine((entries) => new Set(entries.map((entry) => entry.projectId)).size === entries.length),
  identities: z.array(z.object({ id, revision: z.number().int().positive() }).strict()).max(3).default([]),
}).strict();
export const botSetupProposalSchema = z.object({
  id: z.string().uuid(), sessionId: id, callId: id,
  input: botSetupInputSchema,
  projects: z.array(z.object({ id, path: id, label: z.string().max(512), access: z.enum(['read', 'pr', 'merge']) }).strict()).min(1).max(20),
  identities: z.array(botSetupIdentitySchema).max(3),
}).strict();
export type BotSetupProposal = z.output<typeof botSetupProposalSchema>;
const setupMessages = {
  BOT_SETUP_PLACEMENT_UNSUPPORTED: 'Bot setup is unavailable inside an isolated space. Ask in an ordinary OpenChamber session.',
  BOT_SETUP_DISABLED: 'Bot setup is unavailable while the OpenChamber session-control tool is turned off.',
  BOT_SETUP_ORDINARY_SESSION_REQUIRED: 'Bot setup requires an ordinary user session. Bot workers, bot chats and child sessions cannot list setup identities or prepare bots.',
  BOT_SETUP_CALL_CHANGED: 'This tool call already prepared a different proposal. Prepare the changed proposal in a new call.',
  BOT_SETUP_CAPACITY: 'The pending bot proposal limit has been reached. Restart the server before preparing another proposal.',
  BOT_SETUP_PROJECT_UNAVAILABLE: 'A selected project changed or was removed. Prepare a new proposal with current project IDs.',
  BOT_SETUP_IDENTITY_UNAVAILABLE: 'A selected identity changed or was removed, or several identities select the same service. Prepare a new proposal with current identity references.',
  BOT_SETUP_INVALID_REQUEST: 'Only setup.catalog and setup.prepare are available. Bot creation requires the person to review and confirm in the app.',
  BOT_SETUP_PROPOSAL_UNAVAILABLE: 'This bot proposal is unavailable for the requested session and call. Prepare it again.',
  BOT_SETUP_REVIEW_UNAVAILABLE: 'This bot review is unavailable. Review the proposal again in the app.',
  BOT_SETUP_USER_APPROVAL_REQUIRED: 'An agent tool credential cannot approve bot creation. The person must confirm the reviewed configuration in the app.',
} as const;
export const botSetupFailure = (code: keyof typeof setupMessages, statusCode = 409) =>
  new BotServiceError(code, setupMessages[code], 'failed', statusCode);

export const BOT_SETUP_TOOL = 'openchamber_bot_setup';
export const BOT_SETUP_ACTIONS = [
  { action: 'setup.catalog', title: 'List bot setup choices', description: 'Registered projects and redacted existing bot identities, for a bot the user asked to create. Ordinary sessions only.' },
  { action: 'setup.prepare', title: 'Prepare a bot', description: 'Requires proposal. Prepares a manual bot for the person to review and create in the app. Saves no bot and starts no work. You cannot approve it.' },
] as const;
export const BOT_SETUP_PARAMETERS = {
  proposal: {
    type: 'object',
    description: 'Only name, mission, projects [{projectId, access: read|pr|merge}] and identities [{id, revision}] from setup.catalog. No secrets, commands, schedules or provider configuration.',
    properties: {
      name: { type: 'string', maxLength: 120 }, mission: { type: 'string', maxLength: 20_000 },
      projects: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'object',
        properties: { projectId: { type: 'string' }, access: { type: 'string', enum: ['read', 'pr', 'merge'] } },
        required: ['projectId', 'access'], additionalProperties: false } },
      identities: { type: 'array', maxItems: 3, items: { type: 'object', properties: {
        id: { type: 'string' }, revision: { type: 'integer', minimum: 1 },
      }, required: ['id', 'revision'], additionalProperties: false } },
    },
    required: ['name', 'mission', 'projects'], additionalProperties: false,
  },
};
