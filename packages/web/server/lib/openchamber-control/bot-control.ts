import type { OpenCode, SessionInfo, OpenCodeClient } from '@opencode/client';
import type { ControlInput } from './contracts.js';
import type { createOpenChamberSessionService } from '../openchamber-sessions/routes.js';

export type SessionCreationOptions = NonNullable<Parameters<ReturnType<typeof createOpenChamberSessionService>['create']>[1]>;
type SessionSend = ReturnType<typeof createOpenChamberSessionService>['send'];

export type AdmittedListSession = {
  readonly sessionId: string;
  readonly directory: string;
  readonly read?: (withStatus: boolean) => Promise<{
    readonly record: SessionInfo;
    readonly statuses: Awaited<ReturnType<OpenCodeClient['session']['active']>> | null;
  }>;
};

export type BotControlAdmission = {
  readonly input: ControlInput;
  readonly directory?: string | null;
  readonly creation?: SessionCreationOptions;
  readonly sessions?: readonly AdmittedListSession[];
  readonly projectIds?: readonly string[];
  readonly nativePage?: true;
  readonly placedRead?: Parameters<typeof OpenCode.make>[0];
  readonly placedSend?: (payload: NonNullable<Parameters<SessionSend>[1]>) => ReturnType<SessionSend>;
  readonly placedArchive?: {
    readonly client: Parameters<typeof OpenCode.make>[0];
    readonly archive: () => ReturnType<ReturnType<typeof createOpenChamberSessionService>['archive']>;
  };
};

export type BotControlRequest = {
  readonly action: string;
  readonly input: ControlInput;
  readonly callerSessionId?: string | undefined;
  readonly contextSessionId?: string | undefined;
};

export type AdmitBotControl = (request: BotControlRequest) => Promise<BotControlAdmission | null>;
