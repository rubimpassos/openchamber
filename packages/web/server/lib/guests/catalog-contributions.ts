import { resolveLoopbackTarget } from './loopback-target.js';
import type { GuestRecord } from './contracts.js';
import type { PublicGuest } from './catalog.js';

export const copyPublicGuestLoopback = (guest: GuestRecord, row: PublicGuest) => {
  if (guest.loopback) {
    const target = guest.loopbackTarget ?? resolveLoopbackTarget(guest.loopback);
    row.loopback = target.status === 'ready'
      ? { ...guest.loopback, status: 'ready', resolvedPort: target.scope.resolvedPort }
      : { ...guest.loopback, status: 'config-invalid' };
  }
};

export const copyPublicGuestPlanning = (guest: GuestRecord, row: PublicGuest) => {
  if (guest.goal) {
    row.goal = { ...guest.goal };
  }
  if (Array.isArray(guest.messages) && guest.messages.length > 0) {
    row.messages = guest.messages.map((message) => ({ ...message }));
  }
  if (Array.isArray(guest.plans) && guest.plans.length > 0) {
    row.plans = structuredClone(guest.plans);
  }
};
