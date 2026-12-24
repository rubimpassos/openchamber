import type { CloudAgents, CloudLaunch } from '../cloud-agents/runtime.js';
import type { Wait } from './wait-file.js';

export const CLOUD_SOURCE = 'cloud';
export const CLOUD_TITLE = 'Claude Code cloud';
export const CLOUD_POLL_MS = 20_000;
export const CLOUD_LIMIT_MS = 24 * 60 * 60_000;

export type CloudRuns = Pick<CloudAgents, 'launch' | 'check' | 'release' | 'close'>;
export type CloudTask = Parameters<CloudRuns['launch']>[1];

export const isCloud = (wait: Pick<Wait, 'guestId' | 'type'>) => wait.guestId === null && wait.type === CLOUD_SOURCE;

export const cloudStartedText = (launch: CloudLaunch) => `The task runs in ${CLOUD_TITLE} (${launch.args.environment}), apart from this computer, and its report arrives in this session as a message. Tell the user it runs and give the link ${launch.args.url}. Carry on with other work or end your turn; never poll it.`;
