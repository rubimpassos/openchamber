import React from 'react';
import { useMcpStore } from '@/stores/useMcpStore';

export const useMcpStatusElsewhere = (directory: string | null, open: string | null) => {
  const refresh = useMcpStore((store) => store.refresh);
  React.useEffect(() => {
    if (directory !== open) void refresh({ directory, silent: true });
  }, [directory, open, refresh]);
};
