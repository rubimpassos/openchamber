import type { Session } from '@/lib/opencode/model';
import type { ProjectNote, ProjectPlanLink } from '@/lib/projectContextApi';
import { artifactsOf } from '@/lib/sessionArtifacts';
import { splitNoteTitle } from '@/components/session/project-context/knowledgeFormat';

export type ContextDocument = { id: string; kind: 'note' | 'plan' | 'page'; title: string; at: number; session: Session; messageId?: string };

export const contextDocuments = (sessions: readonly Session[], notes: readonly ProjectNote[], plans: readonly ProjectPlanLink[]): ContextDocument[] => {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const documents: ContextDocument[] = artifactsOf(sessions).map(({ session, artifact }) => (
    { id: artifact.callID, kind: 'page', title: artifact.title, at: artifact.at, session, messageId: artifact.messageID }
  ));
  for (const note of notes) {
    const session = note.origin && byId.get(note.origin.sessionId);
    if (session) documents.push({ id: note.id, kind: 'note', title: splitNoteTitle(note.body).title, at: note.updatedAt, session, messageId: note.origin?.messageId });
  }
  for (const plan of plans) {
    const session = plan.session && byId.get(plan.session.sessionId);
    if (session) documents.push({ id: plan.id, kind: 'plan', title: plan.title, at: plan.session?.linkedAt ?? plan.createdAt, session });
  }
  return documents.sort((left, right) => right.at - left.at);
};
