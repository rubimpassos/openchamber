import { z } from 'zod';

// A WebAuthn assertion as the browser hands it over, bounded here and checked by the root component.
export const rootActivationSchema = z.object({
  id: z.string().min(1).max(2048),
  rawId: z.string().min(1).max(2048),
  type: z.literal('public-key'),
  response: z.object({
    clientDataJSON: z.string().min(1).max(16_384),
    authenticatorData: z.string().min(1).max(16_384),
    signature: z.string().min(1).max(4096),
    userHandle: z.string().max(1024).optional(),
  }).strict(),
  clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
  authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
}).strict();
