import React from 'react';

import { usePhoneGuestPanelModes } from '@/hooks/useGuestSurfaces';
import { offeredMobileWorkspaceTabs, type OfferedMobileWorkspaceTab } from '@/lib/mobileWorkspaceTabs';
import { useUIStore } from '@/stores/useUIStore';

export const useOfferedMobileWorkspaceTabs = (): readonly OfferedMobileWorkspaceTab[] => {
  const extensions = usePhoneGuestPanelModes();
  const browserProvider = useUIStore((state) => state.browserProvider);
  return React.useMemo(() => offeredMobileWorkspaceTabs(extensions, browserProvider), [browserProvider, extensions]);
};
