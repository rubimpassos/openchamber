import React from 'react';
import { getProtectedConnection, type ProtectedConnection } from '@/components/sections/mcp/protectedMcp';

export const useProtectedMcpAccount = (connection: ProtectedConnection | null): string | null => {
  const [account, setAccount] = React.useState<string | null>(null);
  const { id, revision, credential } = connection ?? {};
  React.useEffect(() => {
    if (!id || credential !== 'authorized') { setAccount(null); return undefined; }
    let current = true;
    getProtectedConnection(id).then(
      (view) => { if (current) setAccount(view.oauth?.account ?? null); },
      () => { if (current) setAccount(null); },
    );
    return () => { current = false; };
  }, [credential, id, revision]);
  return account;
};
