import React from 'react';

import { toast } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import type { RenderedPageAsk } from '@/lib/opencode/tools';
import { answerRenderedPage } from '@/lib/renderPageAnswer';
import { DeclinePageButton } from './DeclinePageButton';
import type { HtmlRenderAnswerState, HtmlRenderSubmission } from './htmlRender';
import { PageAskStatus } from './PageAskStatus';
import { usePageDecline } from './usePageDecline';
import { isChatActionUnavailable, useChatActionUnavailable } from '@/components/connection/connectionRecovery';

export function useHtmlPageAnswer({ sessionId, callId, ask, readOnly = false, hasNote = false }: {
    readonly sessionId: string;
    readonly callId: string;
    readonly ask: RenderedPageAsk;
    readonly readOnly?: boolean;
    readonly hasNote?: boolean;
}) {
    const { t } = useI18n();
    const [sent, setSent] = React.useState<HtmlRenderSubmission | null>(null);
    const [submitting, setSubmitting] = React.useState(false);
    const offline = useChatActionUnavailable();
    const [notDrawnReport, setNotDrawnReport] = React.useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');
    const notDrawnSent = notDrawnReport === 'sent';
    const answeredSummary = ask.kind === 'answered' ? ask.summary : sent?.summary;
    const open = !readOnly && ask.kind === 'waiting' && answeredSummary === undefined && !notDrawnSent;
    const [decline, declinePage, declineConfirmDialog] = usePageDecline(
        sessionId, callId, open && !offline && !submitting && notDrawnReport !== 'sending',
    );
    const sendDecline = React.useCallback(() => declinePage(hasNote), [declinePage, hasNote]);
    const [declineInPage, setDeclineInPage] = React.useState<boolean | null>(null);
    const answerState = React.useMemo<HtmlRenderAnswerState>(() => {
        if (ask.kind === 'answered') return { waiting: false, answer: ask.data };
        if (sent) return { waiting: false, answer: sent.data };
        return { waiting: open && decline === 'idle', answer: null };
    }, [ask, sent, open, decline]);
    const submit = React.useCallback(async (submission: HtmlRenderSubmission) => {
        if (isChatActionUnavailable()) throw new Error(t('connection.unavailable.reconnectToSubmit'));
        setSubmitting(true);
        try {
            await answerRenderedPage({ sessionId, callId, ...submission });
            setSent(submission);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            toast.error(t('chat.htmlRender.answerFailed'), { description: message });
            throw error;
        } finally {
            setSubmitting(false);
        }
    }, [callId, sessionId, t]);
    const waiting = open && answeredSummary === undefined && decline !== 'declined' && !notDrawnSent;
    const reportNotDrawn = React.useCallback((errors: string[]) => {
        if (isChatActionUnavailable() || !waiting || decline !== 'idle' || notDrawnReport !== 'idle') return;
        setNotDrawnReport('sending');
        answerRenderedPage({ sessionId, callId, notDrawn: errors })
            .then(() => setNotDrawnReport('sent'), () => setNotDrawnReport('failed'));
    }, [callId, decline, notDrawnReport, sessionId, waiting]);
    const declineButton = waiting && declineInPage === false
        ? <DeclinePageButton onDecline={() => { void sendDecline(); }} disabled={offline || submitting || decline === 'sending' || notDrawnReport === 'sending'} />
        : null;
    const status = (
        <>{declineConfirmDialog}<PageAskStatus
            ask={notDrawnSent && ask.kind !== 'not-drawn' ? { kind: 'not-drawn' } : decline === 'declined' && ask.kind === 'waiting' ? { kind: 'declined' } : ask}
            answeredSummary={answeredSummary}
        /></>
    );
    return {
        answerState, submit, sendDecline, setDeclineInPage, waiting, declineButton, status,
        submitting, decline, notDrawnSent, notDrawnReport, reportNotDrawn, offline,
    };
}
