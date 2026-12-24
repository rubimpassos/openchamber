export type CloudFailureCode =
  | 'off'
  | 'enterprise_mode'
  | 'claude_missing'
  | 'claude_signed_out'
  | 'claude_unreachable'
  | 'repository_access'
  | 'limit'
  | 'refused'
  | 'not_found'
  | 'invalid';

export class CloudAgentError extends Error {
  readonly code: CloudFailureCode;
  readonly status: number;

  constructor(message: string, status: number, code: CloudFailureCode) {
    super(message);
    this.name = 'CloudAgentError';
    this.status = status;
    this.code = code;
  }
}

export interface CloudEnvironment {
  id: string;
  name: string;
}
