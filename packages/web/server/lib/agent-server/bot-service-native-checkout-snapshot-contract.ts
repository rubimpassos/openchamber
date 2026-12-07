import { z } from 'zod';
import { branch, sha } from '../bots/services/contracts.js';

export const botCheckoutFileSchema = z.string().min(1).max(4096).refine((value) => !value.startsWith('/') && !value.includes('\\')
  && ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  && value.split('/').every((part) => part !== '..' && part !== ''));
export const botSnapshotSchema = z.object({ baseSha: sha, headSha: sha, baseBranch: branch, remoteSha: sha.nullable(),
  changes: z.array(z.object({ oldPath: botCheckoutFileSchema.optional(), newPath: botCheckoutFileSchema.optional() })
    .refine((value) => value.oldPath || value.newPath)).max(100_000),
  diff: z.string().max(3 * 1024 * 1024), testSha: sha.optional(), fixSha: sha.optional(),
  testFiles: z.array(botCheckoutFileSchema).max(2000).optional() });
