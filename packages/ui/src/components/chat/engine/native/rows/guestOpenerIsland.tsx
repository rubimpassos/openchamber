import type { ChatMessageEntry } from '../../../lib/turns/types';
import { GuestOpenerActivity } from './GuestOpenerActivity';

export const renderGuestOpener = (message: ChatMessageEntry) => <GuestOpenerActivity message={message} />;
