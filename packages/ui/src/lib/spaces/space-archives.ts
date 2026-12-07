
import { create } from 'zustand';

import { normalizePath } from '@/lib/pathNormalization';
import { captureRuntimeInstance, subscribeRuntimeEndpointWillChange } from '@/lib/runtime-switch';

import { listSpaceArchives, type SpaceArchive } from './spaces-api';

type SpaceArchivesState = {
  byDirectory: ReadonlyMap<string, SpaceArchive> | null;
  resetForRuntimeSwitch: () => void;
};

export type SpaceArchiveAddress = { readonly kind: 'space-archive'; readonly directory: string };

let generation = 0;
let reading: Promise<void> | null = null;
let subscribedToRuntime = false;

export const useSpaceArchivesStore = create<SpaceArchivesState>()((set) => ({
  byDirectory: null,
  resetForRuntimeSwitch: () => {
    generation += 1;
    reading = null;
    set({ byDirectory: null });
  },
}));

export const refreshSpaceArchives = (): Promise<void> => {
  if (!subscribedToRuntime && typeof window !== 'undefined') {
    subscribeRuntimeEndpointWillChange(({ runtimeKey, previousRuntimeKey }) => {
      if (runtimeKey !== previousRuntimeKey) useSpaceArchivesStore.getState().resetForRuntimeSwitch();
    });
    subscribedToRuntime = true;
  }
  if (reading) return reading;
  const started = generation;
  const readOnThisRuntime = captureRuntimeInstance();
  const read = listSpaceArchives()
    .then((archives) => {
      if (started !== generation || !readOnThisRuntime()) return;
      const byDirectory = new Map<string, SpaceArchive>();
      for (const archive of archives) {
        const directory = normalizePath(archive.directory);
        if (directory) byDirectory.set(directory, archive);
      }
      useSpaceArchivesStore.setState({ byDirectory });
    })
    .finally(() => {
      if (reading === read) reading = null;
    });
  reading = read;
  return read;
};

export const ensureSpaceArchives = (): void => {
  if (useSpaceArchivesStore.getState().byDirectory !== null) return;
  void refreshSpaceArchives().catch(() => {});
};

export const isSpaceArchiveDirectory = (directory: string | null | undefined): boolean => {
  const key = normalizePath(directory);
  return key !== null && (useSpaceArchivesStore.getState().byDirectory?.has(key) ?? false);
};

export const useSpaceArchiveOf = (directory: string | null | undefined): SpaceArchive | null => {
  const key = normalizePath(directory);
  return useSpaceArchivesStore((state) => (key ? state.byDirectory?.get(key) ?? null : null));
};
