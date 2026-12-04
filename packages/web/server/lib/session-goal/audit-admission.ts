import type { SessionGoal } from './runtime.js';

export interface GoalAuditContext {
  readonly sessionId: string;
  readonly directory: string;
  readonly goal: Readonly<SessionGoal>;
  readonly assistantMessageID: string;
}
export type GoalAuditAdmission = (attempt: GoalAuditContext & {
  readonly checker: 'classifier' | 'small-model';
}) => Promise<{ readonly kind: 'admitted' } | { readonly kind: 'refused' }>;

export class GoalAuditRefusedError extends Error {
  override readonly name = 'GoalAuditRefusedError';
  readonly context: GoalAuditContext;
  constructor(context: GoalAuditContext, options?: ErrorOptions) {
    super('Goal audit was refused by its application owner', options);
    this.context = context;
  }
}
