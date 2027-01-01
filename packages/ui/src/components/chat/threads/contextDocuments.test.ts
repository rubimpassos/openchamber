import { expect, test } from 'bun:test';

import type { Session } from '@/lib/opencode/model';
import type { ProjectNote } from '@/lib/projectContextApi';
import { contextDocuments } from './contextDocuments';

const session = (id: string, artifacts: object[] = []): Session => ({
  id, title: id, projectID: 'p', cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, directory: '/work', time: { created: 1, updated: 1 }, metadata: { openchamber: { artifacts: JSON.parse(JSON.stringify(artifacts)) } },
});
const note = (id: string, updatedAt: number, sessionId?: string): ProjectNote => ({
  id, body: `# ${id}\nbody`, createdAt: 1, updatedAt, source: 'agent', pinned: false, origin: sessionId ? { sessionId, messageId: 'msg' } : undefined,
});

test('only documents that came from the lead or its threads are listed, newest first', () => {
  const sessions = [session('lead'), session('thread', [{ callID: 'c', messageID: 'm', title: 'Page', at: 20 }])];
  const documents = contextDocuments(sessions, [note('Ours', 30, 'lead'), note('Other chat', 40, 'elsewhere'), note('By hand', 50)], [
    { id: 'p1', file: 'a.md', title: 'Plan', createdAt: 1, pinned: false, session: { sessionId: 'thread', linkedAt: 10 } },
    { id: 'p2', file: 'b.md', title: 'Unlinked', createdAt: 60, pinned: false },
  ]);
  expect(documents.map(({ title, session: origin }) => [title, origin.id])).toEqual([['Ours', 'lead'], ['Page', 'thread'], ['Plan', 'thread']]);
});
