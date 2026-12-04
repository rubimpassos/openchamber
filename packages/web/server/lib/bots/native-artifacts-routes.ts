import { z } from 'zod';
import type { Router } from '../shared/http-contracts.js';
import { artifactIdSchema, artifactText, BotArtifactError } from './artifacts-contract.js';
import { nativeArtifactReadSchema } from './native-artifacts-contract.js';
import type { createNativeArtifactHost } from './native-artifacts-host.js';

type Reader = Pick<ReturnType<typeof createNativeArtifactHost>, 'read'>;
const detailSchema = z.object({ sessionId: artifactText, artifactId: artifactIdSchema }).strict();
const failureSchema = z.object({
  code: z.string().regex(/^BOT_[A-Z0-9_]+$/),
  status: z.number().int().min(400).max(599).optional(),
  statusCode: z.number().int().min(400).max(599).optional(),
});

export function registerNativeArtifactReadRoutes(app: Router, nativeArtifacts: Reader | null) {
  app.get('/api/bots/work/:sessionId/artifacts/:artifactId', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    try {
      if (Object.keys(req.query).length) throw new BotArtifactError('BOT_ARTIFACT_QUERY_INVALID', 400);
      const { sessionId, artifactId } = detailSchema.parse(req.params);
      if (!nativeArtifacts) throw new BotArtifactError('BOT_NATIVE_ARTIFACT_READ_UNAVAILABLE', 501);
      const { manifest, payload } = await nativeArtifacts.read(sessionId, artifactId);
      return res.json(nativeArtifactReadSchema.parse({ artifact: manifest.metadata, payload }));
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      const failure = failureSchema.safeParse(error).data;
      return res.status(error instanceof z.ZodError ? 400 : failure?.statusCode ?? failure?.status ?? 500)
        .json({ code: failure?.code ?? 'BOT_ARTIFACT_READ_FAILED' });
    }
  });
}
