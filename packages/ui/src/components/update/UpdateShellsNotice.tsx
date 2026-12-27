import { useI18n } from '@/lib/i18n';
import type { UpdateShellCommand } from '@/lib/web-update';

export function UpdateShellsNotice({ commands }: { commands: UpdateShellCommand[] }) {
  const { t } = useI18n();
  const sessions = new Map<string, UpdateShellCommand[]>();
  for (const command of commands) {
    const sessionId = command.sessionId ?? '';
    sessions.set(sessionId, [...(sessions.get(sessionId) ?? []), command]);
  }
  return (
    <div role="alert" className="mb-3 space-y-2 typography-meta">
      <p className="text-foreground">{t(commands.length > 0 ? 'updateDialog.shells.busy' : 'updateDialog.shells.unknown')}</p>
      {commands.length > 0 && (
        <ul className="max-h-[24dvh] space-y-2 overflow-y-auto rounded-md bg-[var(--surface-muted)] px-3 py-2">
          {[...sessions].map(([sessionId, running]) => (
            <li key={sessionId}>
              <p dir="auto" className="truncate text-foreground">{running[0]?.sessionTitle || t(sessionId ? 'sessions.sidebar.session.untitled' : 'updateDialog.shells.otherCommands')}</p>
              <ul>
                {running.map(({ command }, index) => (
                  <li key={index}>
                    <code dir="ltr" title={command} className="block truncate font-mono text-xs text-muted-foreground">{command}</code>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
