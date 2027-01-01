import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Spinner } from '@/components/ui/spinner';
import { useWaitingPhase } from '@/hooks/useDurationTicker';
import { cn } from '@/lib/utils';
import type { ThreadGroup } from './threadGroups';

const ring = <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />;

export const ThreadMark: React.FC<{ group: ThreadGroup; failed?: boolean }> = ({ group, failed = false }) => {
  if (failed) return <Icon name="error-warning" className="size-4 shrink-0 text-status-error" />;
  if (group === 'working') return <Spinner className="size-4 shrink-0 text-muted-foreground" />;
  if (group === 'resolved') return <Icon name="checkbox-circle" className="size-4 shrink-0 text-muted-foreground" />;
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={cn(
      'size-4 shrink-0',
      group === 'ready' ? 'text-status-success' : group === 'waiting' ? 'text-status-warning' : 'text-muted-foreground',
    )}>
      {group === 'idle' ? <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="1.6 3.3" /> : ring}
      {group === 'ready' ? <path d="M8 4.5a3.5 3.5 0 1 1-3.5 3.5H8z" fill="currentColor" /> : null}
      {group === 'waiting' ? <path d="M8 4.5a3.5 3.5 0 0 1 0 7z" fill="currentColor" /> : null}
    </svg>
  );
};

const DOTS = [0, 1, 2, 3] as const;

export const ThreadDots: React.FC = () => {
  const phase = useWaitingPhase(true, DOTS.length);
  return (
    <span aria-hidden="true" className="inline-flex shrink-0 items-center gap-[0.1875rem]" data-thread-dots="">
      {DOTS.map((dot) => (
        <span key={dot} className={cn('size-[0.1875rem] rounded-full bg-muted-foreground transition-opacity duration-300 motion-reduce:transition-none', dot !== phase && 'opacity-35')} />
      ))}
    </span>
  );
};
