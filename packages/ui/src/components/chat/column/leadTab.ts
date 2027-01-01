import { create } from 'zustand';

import { getRuntimeKey } from '@/lib/runtime-switch';
import { shownContextModes } from '@/lib/workspace/zones';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { normalizeContextPanelDirectoryKey, useUIStore } from '@/stores/useUIStore';
import { useSessionUIStore } from '@/sync/session-ui-store';

type LeadTab = 'threads' | 'context' | 'scheduled' | 'overview' | 'agents';
type Selected = { owner: string | null; tab: LeadTab };

export const useLeadTab = create<Selected>(() => ({ owner: null, tab: 'threads' }));
export const leadTabOf = (owner: string) => (state: Selected): LeadTab => (state.owner === owner ? state.tab : 'threads');

export const showLeadPanel = (directory: string): void => {
  const key = normalizeContextPanelDirectoryKey(directory);
  const { contextPanelByDirectory, contextSurfaceZones, openContextSurface } = useUIStore.getState();
  if (!shownContextModes(contextPanelByDirectory[key], contextSurfaceZones).has('subagents')) openContextSurface(key, 'subagents');
};

export const openLeadThreads = (leadId: string, fallbackDirectory: string, withPanel: boolean): void => {
  const directory = useGlobalSessionsStore.getState().entityById.get(leadId)?.directory ?? fallbackDirectory;
  const { currentSessionId, setCurrentSession } = useSessionUIStore.getState();
  useLeadTab.setState({ owner: `${getRuntimeKey()}\n${leadId}`, tab: 'threads' });
  if (currentSessionId !== leadId) void setCurrentSession(leadId, directory);
  if (withPanel) showLeadPanel(directory);
};
