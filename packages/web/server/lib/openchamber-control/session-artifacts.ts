import { z } from 'zod';

import { asNonEmptyString } from '../shared/guards.js';
import type { ControlInput, ControlOptions, StoredSessionMetadata } from './contracts.js';
import { controlErrorFields } from './error.js';
import type { ControlDependencies } from './service.js';

const ARTIFACTS_LIMIT = 24;

const artifactSchema = z.object({
  callID: z.string().min(1),
  messageID: z.string().min(1),
  title: z.string().min(1),
  at: z.number().finite(),
});

type SessionArtifact = z.infer<typeof artifactSchema>;
export type ArtifactsPatch = { openchamber: { artifacts: SessionArtifact[] } };

const storedSchema = z.object({
  openchamber: z.object({
    artifacts: z.array(z.unknown()).transform((items) => items.flatMap((item) => {
      const parsed = artifactSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    })),
  }),
});

export const artifactsPatch = (metadata: StoredSessionMetadata | undefined, artifact: SessionArtifact): ArtifactsPatch => {
  const stored = storedSchema.safeParse(metadata).data?.openchamber.artifacts ?? [];
  const kept = stored.filter((item) => item.callID !== artifact.callID && item.title !== artifact.title);
  return { openchamber: { artifacts: [...kept, artifact].slice(-ARTIFACTS_LIMIT) } };
};

const keptPageSchema = z.object({ shown: z.literal(true), title: z.string().min(1) });

export const isKeptPage = (input: ControlInput): boolean => (
  typeof input.html === 'string' && input.html.trim() !== '' && input.awaitAnswer !== true && input.answerLater !== true && !input.share
);

type ArtifactKeeperOptions = {
  readonly readSession: (sessionID: string) => Promise<{ location?: { directory?: string } } | null>;
  readonly updateSessionMetadata: ControlDependencies['updateSessionMetadata'];
  readonly now: () => number;
};

export const createArtifactKeeper = ({ readSession, updateSessionMetadata, now }: ArtifactKeeperOptions) => async (
  input: ControlInput,
  result: unknown,
  { contextSessionId, contextCallId: callID, contextMessageId: messageID }: ControlOptions,
): Promise<void> => {
  const title = isKeptPage(input) ? keptPageSchema.safeParse(result).data?.title : undefined;
  if (!updateSessionMetadata || !title || !contextSessionId || !callID || !messageID) return;
  try {
    const directory = asNonEmptyString((await readSession(contextSessionId))?.location?.directory);
    if (directory) await updateSessionMetadata(contextSessionId, (metadata) => artifactsPatch(metadata, { callID, messageID, title, at: now() }), { directory });
  } catch (error) {
    console.warn('[render.page] could not list the page with its session:', controlErrorFields(error)?.message ?? error);
  }
};
