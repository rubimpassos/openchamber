import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/lib/i18n';
import { useSessionTodos } from '@/stores/useSessionTodosStore';
import { useLoadSessionTodos } from '../work-status/useLoadSessionTodos';
import { ThreadMark } from './ThreadMark';
import { shownSteps } from './threadGroups';

export const ThreadSteps: React.FC<{ sessionId: string; directory: string; line: string }> = ({ sessionId, directory, line }) => {
  const { t } = useI18n();
  useLoadSessionTodos(sessionId, directory, true);
  const { earlier, shown, later } = shownSteps(useSessionTodos(sessionId));
  if (shown.length === 0) return <p dir="auto" className="m-0 text-muted-foreground">{line || t('chat.threads.noSteps')}</p>;
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0" data-thread-steps="">
      {earlier > 0 ? <li className="ps-6 text-muted-foreground">{earlier === 1 ? t('chat.threads.earlierStep') : t('chat.threads.earlierSteps', { count: earlier })}</li> : null}
      {shown.map((step, index) => (
        <li key={`${index}-${step.content}`} className="flex items-start gap-2">
          <span className="flex h-[1.35em] w-4 shrink-0 items-center justify-center">
            {step.status === 'completed' ? <Icon name="checkbox-circle-fill" className="size-3.5 text-muted-foreground" />
              : step.status === 'in_progress' ? <Spinner className="size-3.5 text-muted-foreground" />
                : <ThreadMark group="idle" />}
          </span>
          <span dir="auto" className={step.status === 'completed' ? 'min-w-0 text-muted-foreground line-through' : 'min-w-0'}>{step.content}</span>
        </li>
      ))}
      {later > 0 ? <li className="ps-6 text-muted-foreground">{`+${later}`}</li> : null}
    </ul>
  );
};

export const ThreadStepsHover: React.FC<{ sessionId: string; directory: string; line: string; children: React.ReactElement }> = ({ sessionId, directory, line, children }) => (
  <Tooltip>
    <TooltipTrigger asChild>{children}</TooltipTrigger>
    <TooltipContent surface="card" side="bottom" align="start" sideOffset={6} className="w-80 max-w-[calc(100vw-2rem)] px-4 py-3 text-wrap">
      <ThreadSteps sessionId={sessionId} directory={directory} line={line} />
    </TooltipContent>
  </Tooltip>
);
