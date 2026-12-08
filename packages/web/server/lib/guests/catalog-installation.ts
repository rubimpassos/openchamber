import type { GuestCapability } from '@openchamber/sdk';
import type { GuestPackage, GuestRecord } from './contracts.js';
import { effectiveGrants, guestGrantScope } from './grant-scope.js';
import { resolveLoopbackTarget } from './loopback-target.js';

type InstallationLocation = {
  readonly path: string | null;
  readonly folders: GuestRecord['folders'];
};

export const withSource = (guest: GuestPackage, source: string, location: InstallationLocation) => ({
  ...guest,
  source,
  path: location.path,
  folders: location.folders,
});

export const copyPublicGuestFolders = (guest: GuestRecord, row: Pick<GuestRecord, 'folders'>) => {
  if (guest.folders?.length) {
    row.folders = [...guest.folders];
  }
};

type GrantedGuest = GuestRecord & { source: string; capabilityGrants: GuestCapability[] };

// Cache declarations and recorded approvals, never resolved environment values.
// Built-ins keep their existing app-owned automatic approval policy.
export const withCurrentGrants = (guests: GrantedGuest[]): GrantedGuest[] => guests.map(({ capabilityScope, ...guest }) => {
  const loopbackTarget = guest.loopback ? resolveLoopbackTarget(guest.loopback) : undefined;
  const currentScope = guestGrantScope(guest, loopbackTarget);
  return {
    ...guest,
    ...(loopbackTarget ? { loopbackTarget } : {}),
    capabilityGrants: effectiveGrants(
      guest.capabilityGrants,
      guest.source === 'bundled' ? currentScope : capabilityScope,
      currentScope,
    ),
  };
});
