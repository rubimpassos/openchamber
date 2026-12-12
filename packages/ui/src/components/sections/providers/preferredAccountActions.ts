import type { ProviderAccountModeState } from './useProviderAccountMode';

export const preferredAccountActions = (accountMode: ProviderAccountModeState) => ({
  // In the preferred mode, the account chosen here is the one to come back to.
  onActivated: async (account: { id: string }) => {
    if (accountMode.mode === 'preferred') await accountMode.setMode('preferred', account.id);
  },
  // A removed preferred account leaves the provider switching without one.
  onRemoved: async (account: { id: string }) => {
    if (accountMode.mode === 'preferred' && accountMode.preferredId === account.id) await accountMode.setMode('automatic', null);
  },
});
