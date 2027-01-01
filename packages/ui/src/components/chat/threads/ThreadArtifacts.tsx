import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { useArtifactPage } from '@/hooks/useArtifactPage';
import type { Session } from '@/lib/opencode/model';
import { requestMessageFocus } from '@/lib/router/messageFocus';
import type { ThreadArtifact } from '@/lib/sessionArtifacts';
import { cn } from '@/lib/utils';
import { buildHtmlRenderDocument } from '../message/parts/htmlRender';
import { useHtmlRenderTheme } from '../message/parts/useHtmlRenderTheme';

const ArtifactCard: React.FC<ThreadArtifact & { onOpen?: (session: Session) => void }> = ({ session, artifact, onOpen }) => {
  const { ref, html } = useArtifactPage(session, artifact);
  const theme = useHtmlRenderTheme();
  const srcDoc = React.useMemo(() => (html ? buildHtmlRenderDocument(html, theme) : null), [html, theme]);
  return (
    <div ref={ref} className="group/artifact relative w-32 overflow-hidden rounded-lg border border-edge bg-background transition-colors hover:border-foreground/25">
      <div dir="ltr" aria-hidden="true" className="relative flex h-20 items-center justify-center overflow-hidden bg-[var(--surface-subtle)] text-muted-foreground">
        {srcDoc ? (
          <iframe
            srcDoc={srcDoc}
            sandbox=""
            tabIndex={-1}
            title={artifact.title}
            className="pointer-events-none absolute inset-0 size-[500%] max-w-none origin-top-left scale-[0.2] border-0"
            style={{ colorScheme: theme.appearance }}
          />
        ) : <Icon name="pages" className="size-4" />}
      </div>
      <button
        type="button"
        title={artifact.title}
        className="block w-full border-t border-edge px-2 py-1.5 text-start typography-micro text-muted-foreground after:absolute after:inset-0 group-hover/artifact:text-foreground"
        onClick={() => {
          onOpen?.(session);
          requestMessageFocus(session.id, artifact.messageID, true);
        }}
      >
        <bdi className="block truncate">{artifact.title}</bdi>
      </button>
    </div>
  );
};

export const ArtifactCards: React.FC<{
  artifacts: readonly ThreadArtifact[];
  onOpen?: (session: Session) => void;
  className?: string;
}> = ({ artifacts, onOpen, className }) => (artifacts.length === 0 ? null : (
  <ul className={cn('m-0 flex list-none gap-2 p-0', className)} data-thread-artifacts="">
    {artifacts.map(({ session, artifact }) => (
      <li key={`${session.id}:${artifact.callID}`} className="shrink-0">
        <ArtifactCard session={session} artifact={artifact} onOpen={onOpen} />
      </li>
    ))}
  </ul>
));
