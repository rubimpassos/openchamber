import React from 'react';

import { opencodeClient } from '@/lib/opencode/client';
import type { Session } from '@/lib/opencode/model';
import { renderedPage } from '@/lib/opencode/tools';
import { getRuntimeKey } from '@/lib/runtime-switch';
import type { SessionArtifact } from '@/lib/sessionArtifacts';

const CACHED_PAGES = 24;
const pages = new Map<string, string>();

function remember(key: string, html: string): void {
  pages.delete(key);
  pages.set(key, html);
  const oldest = pages.keys().next().value;
  if (pages.size > CACHED_PAGES && oldest !== undefined) pages.delete(oldest);
}

export function useArtifactPage(session: Session, { callID, messageID }: SessionArtifact) {
  const { id: sessionID, directory } = session;
  const key = `${getRuntimeKey()}:${sessionID}:${callID}`;
  const ref = React.useRef<HTMLDivElement>(null);
  const [read, setRead] = React.useState<{ key: string; html: string } | null>(null);
  React.useEffect(() => {
    const node = ref.current;
    if (!node || pages.has(key)) return undefined;
    const controller = new AbortController();
    const load = async () => {
      const { parts } = await opencodeClient.getSessionMessage(sessionID, messageID, directory, controller.signal);
      for (const part of parts) {
        const html = part.type === 'tool' && part.callID === callID ? renderedPage(part.tool, part.state)?.html : undefined;
        if (!html || controller.signal.aborted) continue;
        remember(key, html);
        setRead({ key, html });
      }
    };
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      load().catch((error: unknown) => {
        if (!controller.signal.aborted) console.warn('[artifacts] could not read the page for its thumbnail:', error);
      });
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      controller.abort();
    };
  }, [key, sessionID, directory, messageID, callID]);
  return { ref, html: read?.key === key ? read.html : pages.get(key) ?? null };
}
