import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/lib/i18n';
import type { CatalogComponent, CatalogEntry, CatalogPluginComponent } from '@/lib/integrations-catalog/registry';
import type { InstalledMcp } from './installedMcp';

export type ConfirmRequest =
  | { kind: 'plugin-install'; entry: CatalogEntry; component?: CatalogComponent }
  | { kind: 'uninstall'; entry: CatalogEntry };

type Props = {
  readonly request: ConfirmRequest;
  readonly busy: boolean;
  readonly accounts: readonly InstalledMcp[];
  readonly onClose: () => void;
  readonly onInstall: (entry: CatalogEntry, component?: CatalogComponent) => Promise<void>;
  readonly onUninstall: (entry: CatalogEntry) => Promise<void>;
};

export function CatalogConfirm({ request, busy, accounts, onClose, onInstall, onUninstall }: Props): ReactNode {
  const { t } = useI18n();
  const { entry } = request;
  const installs = request.kind === 'plugin-install';
  const spec = entry.components.find((component): component is CatalogPluginComponent => component.kind === 'plugin')?.spec ?? '';
  const description = installs ? t('integrationsCatalog.plugin.confirm.description', { spec })
    : !accounts.some(({ kind }) => kind === 'protected') ? t('integrationsCatalog.uninstall.description', { name: entry.name })
      : accounts.length > 1 ? t('integrationsCatalog.accounts.uninstall', { count: accounts.length }) : t('settings.mcp.protected.delete.description');
  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t(installs ? 'integrationsCatalog.plugin.confirm.title' : 'integrationsCatalog.uninstall.title', { name: entry.name })}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={onClose}>{t('integrationsCatalog.plugin.confirm.cancel')}</Button>
          {installs ? (
            <Button variant="default" size="sm" disabled={busy} onClick={() => { onClose(); void onInstall(entry, request.component); }}>
              {t('integrationsCatalog.action.install')}
            </Button>
          ) : (
            <Button variant="destructive-confirm" size="sm" disabled={busy} onClick={() => void onUninstall(entry)}>
              {t('integrationsCatalog.uninstall.confirm')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
