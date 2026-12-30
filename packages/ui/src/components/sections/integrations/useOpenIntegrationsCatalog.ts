import { isVSCodeRuntime } from '@/lib/desktop';
import { useDeviceInfo } from '@/lib/device';
import { isMobileSurfaceRuntime } from '@/lib/runtimeSurface';
import { useEnterpriseMode } from '@/stores/useEnterprisePolicyStore';
import { useUIStore } from '@/stores/useUIStore';

const openCatalog = (target?: string) => {
  const ui = useUIStore.getState();
  ui.setSettingsDialogOpen(false);
  ui.setIntegrationsCatalogOpen(true, target);
};

export const useOpenIntegrationsCatalog = (): typeof openCatalog | null => {
  const enterpriseMode = useEnterpriseMode();
  const { isMobile } = useDeviceInfo();
  return !enterpriseMode && !isMobile && !isVSCodeRuntime() && !isMobileSurfaceRuntime() ? openCatalog : null;
};
