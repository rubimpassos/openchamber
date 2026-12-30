import type { ComponentProps } from 'react';
import { readMcpStatusError } from '@/components/sections/mcp/mcpServerState';
import { useIntegrationPolicyBlock } from '@/components/sections/shared/useIntegrationPolicyBlock';
import { catalogEntryOfServer, interpolateCatalogTokens } from '@/lib/integrations-catalog/inputs';
import { useMcpStore } from '@/stores/useMcpStore';
import { CatalogConnection } from './CatalogConnection';
import { installedMcpState, installedMcpUrl, type InstalledMcp } from './installedMcp';

type Props = Omit<ComponentProps<typeof CatalogConnection>, 'connection' | 'state' | 'error' | 'inputs'> & {
  readonly installed: InstalledMcp;
};

export function CatalogAccount({ installed, entry, mcp, directory: open, ...rest }: Props) {
  const directory = installed.kind === 'protected' || installed.directory === null ? open : installed.directory || null;
  const runtime = useMcpStore((store) => store.getStatusForDirectory(directory)[entry.id]);
  const blocked = useIntegrationPolicyBlock(directory)(`mcp:${entry.id}`);
  const url = installedMcpUrl(installed);
  const inputs = catalogEntryOfServer(entry.id, url)?.inputs ?? null;
  const signsIn = installed.kind === 'protected' || (inputs && mcp.remote && interpolateCatalogTokens(mcp.remote.url, inputs) === url?.split('#')[0]);
  return (
    <section className="oc-tile flex flex-col gap-3 rounded-xl p-4">
      <CatalogConnection
        {...rest}
        entry={entry}
        mcp={mcp}
        directory={directory}
        connection={installed.kind === 'protected' ? installed.card.connection : null}
        state={installedMcpState(installed, { blocked, runtime })}
        error={readMcpStatusError(runtime)}
        inputs={signsIn ? inputs : null}
      />
    </section>
  );
}
