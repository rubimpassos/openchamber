import { z } from 'zod';

// The usage sweep answers for one provider only: the Anthropic OAuth usage
// endpoint, which every stored Claude account's own token can read.
export const USAGE_PROVIDER_ID = 'anthropic';
export const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';

export const usageReportSchema = z.object({
  providerID: z.literal(USAGE_PROVIDER_ID),
  accounts: z.array(z.object({
    id: z.string().min(1).max(200),
    label: z.string().max(200).catch(''),
    usage: z.unknown(),
  })).min(1).max(20),
});

export const querySchema = z.object({
  providerID: z.string().min(1).optional(),
  sessionID: z.string().optional(),
  modelID: z.string().min(1).optional(),
});

export const sessionAccountBodySchema = z.object({
  sessionID: z.string().min(1).max(200),
  providerID: z.string().min(1).max(200).optional().catch(undefined),
  modelID: z.string().min(1).max(200).optional().catch(undefined),
  activeCredentialID: z.string().min(1).max(200).optional().catch(undefined),
});

export const requestAccountBodySchema = z.object({
  sessionID: z.string().min(1).max(200),
  providerID: z.string().min(1).max(200),
  modelID: z.string().min(1).max(200).optional().catch(undefined),
  activeCredentialID: z.string().min(1).max(200).optional().catch(undefined),
});

export const providerAccountPutSchema = z.object({
  providerID: z.string().min(1).max(200),
  credentialID: z.string().min(1).max(200).nullable(),
});

export const sessionAccountPutSchema = z.object({
  sessionID: z.string().min(1).max(200),
  providerID: z.string().min(1).max(200),
  mode: z.enum(['global', 'preferred', 'fixed']),
  credentialID: z.string().min(1).max(200).optional(),
});
