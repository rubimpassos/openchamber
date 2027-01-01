import React from 'react';
import type { useOrphanedQuestions } from '@/lib/questions/useOrphanedQuestions';
import { useScopedBlockingForms, useScopedBlockingPermissions } from '@/sync/sync-context';
import { BtwPanel } from '../btw/BtwPanel';
import { btwHoldsDock, isBtwOpen, useBtwPanelState } from '../btw/useBtwPanelState';
import { FormDock } from '../FormDock';
import { PermissionDock } from '../PermissionDock';
import { LeadQuestionDock } from './LeadQuestionDock';
import { useShownSession } from './useShownSession';

const ignoreExit = () => {};

export function SessionDocks({ directory: columnDirectory, hidden, onExitBtw, orphaned }: {
    directory: string | undefined;
    hidden: boolean;
    onExitBtw?: () => void;
    orphaned?: Pick<ReturnType<typeof useOrphanedQuestions>, 'questions' | 'refresh'>;
}) {
    const { session, early } = useShownSession();
    const { sessionId } = session;
    const directory = early ? session.directory ?? undefined : columnDirectory;
    const btw = useBtwPanelState(sessionId, directory);
    const permissions = useScopedBlockingPermissions(sessionId, directory);
    const forms = useScopedBlockingForms(sessionId, directory);
    const lostQuestions = early ? undefined : orphaned?.questions;
    const asked = permissions.length + forms.length + (lostQuestions?.length ?? 0) > 0;
    const btwVisible = btwHoldsDock(btw, asked);
    const covered = hidden || (onExitBtw !== undefined && (isBtwOpen(btw) || btwVisible));
    return (
        <React.Fragment key={sessionId ?? ''}>
            <PermissionDock sessionId={sessionId} directory={directory} hidden={covered} />
            <FormDock sessionId={sessionId} directory={directory} hidden={covered || permissions.length > 0}
                orphanedQuestions={lostQuestions} onOrphanedResolved={orphaned?.refresh} />
            <LeadQuestionDock sessionId={sessionId} directory={directory} hidden={covered || asked} />
            {onExitBtw && sessionId ? <BtwPanel parentSessionId={sessionId} panel={btw} hidden={!btwVisible} onExit={early ? ignoreExit : onExitBtw} /> : null}
        </React.Fragment>
    );
}
