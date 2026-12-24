import { fixLoopConfigSchema } from '@/lib/prFixLoop';
import { useUIStore } from '@/stores/useUIStore';

import { fromSchema } from './parsers';
import type { SettingsFieldSpec } from './registry';

type PrFixLoopDefaults = ReturnType<typeof useUIStore.getState>['prFixLoopDefaults'];

const prFixLoopDefaults: SettingsFieldSpec<PrFixLoopDefaults> = {
  scope: 'profile', surfaces: ['web', 'desktop', 'mobile'],
  parse: fromSchema(fixLoopConfigSchema.partial()),
  ui: {
    read: () => useUIStore.getState().prFixLoopDefaults,
    write: (value) => useUIStore.getState().setPrFixLoopDefaults(value),
    autoSave: true,
    initial: () => useUIStore.getInitialState().prFixLoopDefaults,
  },
};

export const PR_FIX_LOOP_FIELDS = { prFixLoopDefaults };
