import { isHostManagedInstall, requestHostUpdate } from '../host-install/managed.js';
import type { UpdateCheckResult } from '../package-manager.js';
import type { Response } from '../shared/http-contracts.js';

export interface HostInstall {
  isManaged: () => boolean;
  requestUpdate: () => void;
}

export const hostInstallOnDisk: HostInstall = { isManaged: isHostManagedInstall, requestUpdate: requestHostUpdate };

export function answerHostManagedUpdate(res: Response, hostInstall: HostInstall, version: UpdateCheckResult['version']) {
  try {
    hostInstall.requestUpdate();
  } catch (error) {
    return res.status(500).json({ error: `Could not ask the host updater for the update: ${error instanceof Error ? error.message : error}` });
  }
  return res.json({
    success: true,
    message: 'The host updater installs the update and restarts OpenChamber',
    version,
    packageManager: 'host-updater',
    autoRestart: true,
    restartManager: 'host-updater',
  });
}
