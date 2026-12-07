import { assertPromptResponse } from '../opencode/prompt-response.js';
import { unwrapOpenCodeResponse } from '../opencode/response-envelope.js';
import { createSessionActivityProbe, type SessionActivityOptions, type SessionReadFetch } from '../opencode/session-activity.js';
import { isRecord, isString } from '../shared/object-guards.js';
import type { JsonValue } from '../shared/json-values.js';
import type { SessionMetadata } from '../openchamber-sessions/session-metadata-store.js';
import { readObjective } from './objectives.js';

export interface GoalRecoverySession {
  readonly sessionId: string;
  readonly directory: string;
  readonly metadata: SessionMetadata | null;
}

export interface SessionGoalExecutionBackend extends Pick<SessionActivityOptions, 'buildOpenCodeUrl' | 'getOpenCodeAuthHeaders'> {
  readonly fetchImpl: SessionReadFetch;
  readonly readObjective: (sessionId: string) => Promise<string | null>;
  readonly listRecoverySessions: () => Promise<readonly GoalRecoverySession[] | null>;
}

export type GoalBackendOptions =
  | { readonly executionBackend: SessionGoalExecutionBackend }
  | (Pick<SessionActivityOptions, 'buildOpenCodeUrl' | 'getOpenCodeAuthHeaders'> & { readonly executionBackend?: undefined });

interface GoalFetchOptions {
  readonly directory?: string;
  readonly method?: 'GET' | 'POST';
  readonly body?: { readonly text: string };
  readonly query?: Record<string, string>;
}

interface GoalRequestHeaders {
  Accept: string;
  'Content-Type'?: string;
}

const FETCH_TIMEOUT_MS = 10_000;

export const createGoalBackend = (options: GoalBackendOptions) => {
  const scoped = options.executionBackend;
  const transport = options.executionBackend ? options.executionBackend : {
    buildOpenCodeUrl: options.buildOpenCodeUrl,
    getOpenCodeAuthHeaders: options.getOpenCodeAuthHeaders,
    fetchImpl: (url: string | URL, init?: RequestInit) => fetch(url, init),
  };
  const request = async (fetchPath: string, { directory, method = 'GET', body, query }: GoalFetchOptions = {}) => {
    const base = transport.buildOpenCodeUrl(fetchPath, '');
    const params = new URLSearchParams(query || {});
    if (directory) params.set('directory', directory);
    const search = params.toString();
    const acceptHeaders: GoalRequestHeaders = { Accept: 'application/json' };
    if (body) acceptHeaders['Content-Type'] = 'application/json';
    const init: RequestInit = {
      method, headers: { ...acceptHeaders, ...transport.getOpenCodeAuthHeaders() },
    };
    if (!scoped) init.signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    if (body) init.body = JSON.stringify(body);
    const response = await transport.fetchImpl(search ? `${base}?${search}` : base, init);
    if (method === 'POST' && fetchPath.endsWith('/prompt')) {
      await assertPromptResponse(response, 'session.prompt');
    } else if (!response.ok) {
      throw new Error(`OpenCode ${method} ${fetchPath} failed with ${response.status}`);
    }
    const payload: JsonValue = await response.json().catch(() => null);
    return unwrapOpenCodeResponse(payload);
  };
  const listRecoverySessions = async (): Promise<readonly GoalRecoverySession[] | null> => {
    if (scoped) return scoped.listRecoverySessions();
    const page = await request('/api/session', {
      query: { parentID: 'null', archived: 'false', order: 'desc', limit: '50' },
    });
    const data = isRecord(page) ? page.data : undefined;
    if (!Array.isArray(data)) return null;
    return data.flatMap((record) => {
      if (!isRecord(record) || !isString(record.id) || !record.id) return [];
      const location = isRecord(record.location) ? record.location : null;
      return [{
        sessionId: record.id,
        directory: isString(location?.directory) ? location.directory : '',
        metadata: isRecord(record.metadata) ? record.metadata : null,
      }];
    });
  };
  return {
    request,
    activityProbe: createSessionActivityProbe({ ...transport, timeoutMs: FETCH_TIMEOUT_MS }),
    readObjective: scoped ? (sessionId: string) => scoped.readObjective(sessionId) : readObjective,
    listRecoverySessions,
  };
};
