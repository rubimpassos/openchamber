import React from 'react';

import { toast } from '@/components/ui';
import { copyTextToClipboard } from '@/lib/clipboard';
import { isDesktopShell, isVSCodeRuntime } from '@/lib/desktop';
import { useI18n } from '@/lib/i18n';
import { isCapacitorApp } from '@/lib/platform';
import { buildSessionLink, type MessageLinkForm } from '@/lib/sessionLinks';

const resolveMessageLinkForm = (): MessageLinkForm | null => {
    if (isVSCodeRuntime()) return null;
    if (isDesktopShell() || isCapacitorApp()) return { kind: 'deep-link' };
    return { kind: 'web', origin: window.location.origin, pathname: window.location.pathname };
};

export const useCopyMessageLink = (sessionId: string | undefined, messageId?: string): (() => void) | undefined => {
    const { t } = useI18n();
    return React.useMemo(() => {
        const form = sessionId ? resolveMessageLinkForm() : null;
        const link = sessionId && form ? buildSessionLink(sessionId, form, messageId) : null;
        if (!link) return undefined;
        return () => {
            void copyTextToClipboard(link).then((result) => {
                if (result.ok) {
                    toast.success(t('chat.messageBody.toast.linkCopied'));
                } else {
                    toast.error(t('chat.messageBody.toast.linkCopyFailed'));
                }
            });
        };
    }, [messageId, sessionId, t]);
};
