import { z } from 'zod';

import { parseMetadata } from '@/lib/metadataParse';
import type { Session } from '@/lib/opencode/model';

const artifactSchema = z.object({ callID: z.string(), messageID: z.string(), title: z.string().min(1), at: z.number().finite() });

const artifactsSchema = z.object({
  openchamber: z.object({
    artifacts: z.array(z.unknown()).transform((items) => items.flatMap((item) => {
      const parsed = artifactSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    })),
  }),
});

const NONE: SessionArtifact[] = [];

export type SessionArtifact = z.infer<typeof artifactSchema>;

const readSessionArtifacts = (session: Pick<Session, 'metadata'> | null | undefined): SessionArtifact[] => (
  parseMetadata(artifactsSchema, session?.metadata).data?.openchamber.artifacts ?? NONE
);

export type ThreadArtifact = { session: Session; artifact: SessionArtifact };

export const artifactsOf = (sessions: readonly Session[]): ThreadArtifact[] => sessions
  .flatMap((session) => readSessionArtifacts(session).map((artifact) => ({ session, artifact })))
  .sort((left, right) => right.artifact.at - left.artifact.at);
