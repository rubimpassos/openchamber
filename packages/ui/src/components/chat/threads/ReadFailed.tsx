import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/i18n';

export function ReadFailed({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const { t } = useI18n();
  return (
    <div role="status" className="flex items-center gap-2 px-3 py-2 typography-meta text-muted-foreground">
      {message}
      {onRetry ? <Button size="xs" variant="outline" onClick={onRetry}>{t('contextPanel.preview.actions.retry')}</Button> : null}
    </div>
  );
}
