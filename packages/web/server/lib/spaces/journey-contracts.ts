import type { z } from 'zod';
import type { NativeBotCheckoutSource, transferSourceSchema } from './transfer-bundle.js';
import type { CodeOutSummary } from './code-out-contracts.js';

export interface McpSubjectResult { readonly ok: boolean; readonly code?: string | undefined }
export interface McpSubjects {
  set(subject: string, connections: string[]): Promise<McpSubjectResult>;
  remove(subject: string): Promise<McpSubjectResult>;
}
export interface InternalCreation {
  readonly sourceDirectory?: string | undefined;
  readonly source?: z.infer<typeof transferSourceSchema> | undefined;
  readonly onAllocated?: ((entry: { id: string; directory: string }) => Promise<void>) | undefined;
  readonly waitUntilReady?: boolean;
}
export type RootActivationRequest = { readonly op: 'create'; readonly request: unknown } | { readonly op: 'start'; readonly spaceId: string };
export interface ApprovalCredential { readonly id: string; readonly publicKey: string; readonly rpID: string }

export type NativeSpaceExportCapture = {
  readonly spaceId: string;
  readonly sourceDirectory: string;
  readonly spacePath: string;
  readonly source: NativeBotCheckoutSource;
};
export type NativeSpaceExportResult = Readonly<CodeOutSummary> & {
  readonly association: { readonly spaceId: string; readonly source: NativeBotCheckoutSource };
};
export type NativeSpaceExport = (capture: NativeSpaceExportCapture) => Promise<NativeSpaceExportResult>;
export type NativeSpaceCheckpointCapture = NativeSpaceExportCapture & { readonly parent: string };
export type NativeSpaceCheckpointResult = NativeSpaceExportResult & { readonly parent: string };
export type NativeSpaceCheckpoint = (capture: NativeSpaceCheckpointCapture) => Promise<NativeSpaceCheckpointResult>;
