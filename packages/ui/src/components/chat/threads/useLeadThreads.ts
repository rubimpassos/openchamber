import React from 'react';

import type { Session } from '@/lib/opencode/model';
import { getLinkedSidebarChanges } from '@/lib/linkedIssues';
import { readSessionReport, type getLeadDigest, type LeadQuestion } from '@/lib/sessionLead';
import { isWorkflowAgentSession } from '@/lib/sessionWorkflowMetadata';
import { useRepositoryUrlMatcher } from '@/lib/source-control/repositoryUrlMatcher';
import { repositoryThread } from '@/lib/trackedItems/fromLinks';
import { useTrackedItems } from '@/lib/trackedItems/interest';
import { useTrackedPullVisualSummaries } from '@/stores/useTrackedItemsStore';
import { useSessionsWithListedChildren } from '../work-status/useSubagentCostRollup';
import { useLeadChildren, type LeadChild } from '../column/leadTracks';
import { THREAD_GROUPS, threadGroupOf, type ThreadGroup } from './threadGroups';

export type LeadThread = { session: Session; state: LeadChild['state']; group: ThreadGroup; line: string };

const SETTLED_STATES = new Set(['merged', 'closed']);
const plain = (text: string) => text.replace(/`/g, '');

export function useLeadThreads(leadId: string, digest: ReturnType<typeof getLeadDigest>, questions: readonly LeadQuestion[]): ReadonlyMap<ThreadGroup, readonly LeadThread[]> {
  const all = useSessionsWithListedChildren(leadId);
  const sessions = React.useMemo(() => all.filter((session) => session.parentID === leadId && !isWorkflowAgentSession(session)), [all, leadId]);
  const children = useLeadChildren(sessions.map((session) => session.id));
  const matcher = useRepositoryUrlMatcher();
  const links = React.useMemo(() => sessions.flatMap((session) => getLinkedSidebarChanges(session, matcher).flatMap((change) => (
    change.repository ? [{ sessionId: session.id, item: repositoryThread('pull', change.repository), url: change.url, title: change.title }] : []
  ))), [matcher, sessions]);
  useTrackedItems(React.useMemo(() => links.map((link) => link.item), [links]));
  const pulls = useTrackedPullVisualSummaries(links);
  return React.useMemo(() => {
    const open = new Set(links.flatMap(({ sessionId }, index) => (SETTLED_STATES.has(pulls[index]?.visualState ?? '') ? [] : [sessionId])));
    const asked = new Map(questions.flatMap((question) => (question.sessionId ? [[question.sessionId, question.title] as const] : [])));
    const tracks = new Map((digest?.tracks ?? []).flatMap((track) => (track.sessionId ? [[track.sessionId, track.line] as const] : [])));
    const groups = new Map<ThreadGroup, LeadThread[]>(THREAD_GROUPS.map((group) => [group, []]));
    for (const session of sessions) {
      const state = children.get(session.id)?.state ?? null;
      const report = readSessionReport(session);
      const group = threadGroupOf(state, { asked: asked.has(session.id), openPullRequest: open.has(session.id) });
      const line = asked.get(session.id) ?? (state?.kind === 'waiting' ? state.waitingFor : undefined) ?? tracks.get(session.id) ?? report?.summary ?? '';
      groups.get(group)?.push({ session, state, group, line: plain(line) });
    }
    for (const threads of groups.values()) threads.sort((left, right) => right.session.time.updated - left.session.time.updated);
    return groups;
  }, [children, digest, links, pulls, questions, sessions]);
}
