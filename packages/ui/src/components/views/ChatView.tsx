import React from 'react';
import { ChatContainer } from '@/components/chat/ChatContainer';
import { ChatErrorBoundary } from '@/components/chat/ChatErrorBoundary';
import { useSessionUIStore } from '@/sync/session-ui-store';

type ChatViewProps = {
    active?: boolean;
    readOnly?: boolean;
    pinnedSession?: { sessionId: string; directory: string | null };
    leadDigest?: boolean;
    registerParentSessionBack?: (handler: (() => void) | null) => void;
    savePlaceRef?: React.Ref<() => void>;
};

export const ChatView: React.FC<ChatViewProps> = ({
    active = true,
    readOnly = false,
    pinnedSession,
    leadDigest,
    registerParentSessionBack,
    savePlaceRef,
}) => {
    const currentSessionId = useSessionUIStore((state) => (pinnedSession ? null : state.currentSessionId));

    return (
        <ChatErrorBoundary sessionId={pinnedSession?.sessionId ?? currentSessionId ?? undefined}>
            <ChatContainer
                active={active}
                readOnly={readOnly}
                pinnedSession={pinnedSession}
                leadDigest={leadDigest}
                registerParentSessionBack={registerParentSessionBack}
                savePlaceRef={savePlaceRef}
            />
        </ChatErrorBoundary>
    );
};
