import type { createOpenCodeClient } from '../openchamber-sessions/opencode-client.js';
import type { PermissionRule } from '../opencode/permission-rules.js';

type InstructionEntries = ReturnType<typeof createOpenCodeClient>['experimental']['session']['instructions']['entry'];

export interface KnowledgeNoteOrigin {
  sessionId: string;
  messageId?: string;
}

export interface KnowledgeNote {
  id: string;
  body: string;
  createdAt: number;
  origin?: KnowledgeNoteOrigin;
}

export interface KnowledgePlan {
  id: string;
  title: string;
  body: string;
}

export interface MemoryTitle {
  title: string;
  createdAt: number;
  updatedAt?: number | undefined;
  flagged?: boolean | undefined;
}

export interface MemoryIndex {
  global: MemoryTitle[];
  project: MemoryTitle[];
  enabled?: boolean | undefined;
  complete?: boolean | undefined;
}

export interface MemoryIndexMeasurement {
  budget: number;
  used: number;
  omitted: number;
}

export interface SessionPins {
  notes: string[];
  plans: string[];
  copies?: PinCopy[];
}

export interface PinCopy { kind: 'note' | 'plan'; id: string; body: string; title: string }

export interface Checkout {
  directory: string;
  branch: string;
  placeholder?: boolean;
}

export interface KnowledgeInput {
  notes?: Pick<KnowledgeNote, 'body' | 'createdAt'>[] | undefined;
  plans?: KnowledgePlan[] | undefined;
  memory: MemoryIndex;
  linking?: boolean;
  naming?: boolean;
  rendering?: boolean;
  secrets?: boolean;
  workflows?: boolean;
  projectActions?: boolean;
  readAloud?: boolean;
  machines?: boolean;
  cloud?: boolean;
  checkout?: Checkout | null;
  responseStyleInstruction?: string | null | undefined;
  extensions?: string | undefined;
  lead?: { brief: string | null | undefined; modelApproval?: boolean } | null | undefined;
}

export interface KnowledgeCollector {
  collect(directory: string): Promise<KnowledgeInput>;
}

export interface KnowledgeEntries {
  'openchamber.pinned'?: string;
  'openchamber.memory': string;
  'openchamber.guidance': string;
  'openchamber.naming': string;
  'openchamber.machines': string;
  'openchamber.actions': string;
  'openchamber.render': string;
  'openchamber.secrets': string;
  'openchamber.workflow': string;
  'openchamber.cards': string;
  'openchamber.memory-rules': string;
  'openchamber.checkout'?: string;
  'openchamber.response-style'?: string;
  'openchamber.extensions'?: string;
  'openchamber.lead'?: string;
  'openchamber.lead-brief'?: string;
}

export interface KnowledgeSummaryNote {
  id: string;
  body: string;
  origin?: KnowledgeNoteOrigin | null;
}

export interface KnowledgeSummary {
  notes: KnowledgeSummaryNote[];
  plans: Pick<KnowledgePlan, 'id' | 'title'>[];
  unreadablePlans?: string[];
  memory: { global: number; project: number };
}

export interface KnowledgeSyncOptions {
  readonly includeMemorySaveRule?: boolean;
}

export interface SessionKnowledgeDependencies {
  projectContextRuntime: {
    readContext: (projectId: string) => Promise<{
      notes: KnowledgeNote[];
      plans: Pick<KnowledgePlan, 'id' | 'title'>[];
      sharedPlansError?: string | undefined;
    }>;
    readPlan: (projectId: string, planId: string) => Promise<{ body: string } | null>;
  };
  agentMemoryRuntime: {
    readAll: (projectId: string | null) => Promise<{
      global: MemoryTitle[];
      project: MemoryTitle[];
      globalFailed: boolean;
      projectFailed: boolean;
    }>;
  };
  resolveProjectId: (directory: string) => Promise<string | null>;
  isAgentMemoryEnabled?: () => Promise<boolean>;
  isToolHost?: (directory: string) => Promise<boolean | null>;
  readAgentRules?: (sessionId: string, directory: string, nextAgent?: string) => Promise<PermissionRule[] | null>;
  isMemoryToolAvailable?: () => Promise<boolean>;
  isSessionLinkingAvailable?: (() => boolean | Promise<boolean>) | null;
  isWorkNamingAvailable?: (directory: string) => boolean | Promise<boolean>;
  readCheckoutBranch?: ((directory: string) => string | null | Promise<string | null>) | null;
  readPlaceholderBranch?: ((directory: string, branch: string) => string | null | Promise<string | null>) | null;
  isPageRenderingAvailable?: () => boolean | Promise<boolean>;
  isReadAloudEnabled?: () => boolean | Promise<boolean>;
  isSecretRequestAvailable?: () => boolean | Promise<boolean>;
  isWorkflowAvailable?: () => boolean | Promise<boolean>;
  hasProjectActions?: (directory: string) => boolean | Promise<boolean>;
  isMachineWorkAvailable?: () => boolean | Promise<boolean>;
  isCloudAvailable?: () => boolean | Promise<boolean>;
  readExtensionInstructions?: (directory: string) => Promise<string | null>;
  readLeadBrief?: ((sessionId: string) => Promise<string | null>) | null;
  isLeadModelApprovalEnabled?: () => Promise<boolean>;
  readSessionMetadata?: ((sessionId: string) => Promise<SessionMetadata | undefined>) | null;
  persistSessionMetadata?: ((sessionId: string, directory: string, patch: {
    openchamber: { project_context_pins: SessionPins };
  }) => Promise<SessionMetadata>) | null;
  instructionEntries?: {
    list?: (sessionId: string, directory: string) => ReturnType<InstructionEntries['list']>;
    put: (sessionId: string, directory: string, key: string, text: string) => ReturnType<InstructionEntries['put']>;
    remove: (sessionId: string, directory: string, key: string) => ReturnType<InstructionEntries['remove']>;
  } | null;
}
export interface SessionMetadata {
  openchamber?: unknown;
}

export interface OpenChamberMetadata {
  project_context_pins?: unknown;
}

export interface StoredPins {
  copies?: unknown;
  notes?: unknown;
  plans?: unknown;
}
