import { useGuestMessagePresentation, userMessageText } from '@/lib/guests/message-presentation';
import type { ChatMessageEntry } from '../../../lib/turns/types';
import { GuestMessageActivity } from '../../../message/GuestMessageActivity';

export function GuestOpenerActivity({ message }: { readonly message: ChatMessageEntry }) {
    const presentation = useGuestMessagePresentation(userMessageText(message.parts));
    return presentation ? <GuestMessageActivity messageId={message.info.id} presentation={presentation} /> : null;
}
