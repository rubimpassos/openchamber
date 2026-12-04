import fs from 'node:fs/promises';
import { OpenCode } from '@opencode/client';
import { afterEach, vi } from 'vitest';
import { z } from 'zod';
import { botInputDigest } from './effect-owner.js';
import { BotServiceError } from './services/contracts.js';
import { createBotWorkGoalAuthority } from './work-goal-authority.js';
import { createBotWorkGoalInference } from './work-goal-inference.js';
import { setUnavailableRetryDelaysForTest } from '../small-model/index.js';
import type { SmallModelSettings } from '../small-model/contracts.js';
import type { BotWorkGoal, BotWorkGoalAttempt } from './work-goal-authority.js';
import type { BotWorkQueueTarget } from './work-queue.js';

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setUnavailableRetryDelaysForTest();
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});
export const target: BotWorkQueueTarget = {
  sessionId: 'ses_work', capture: {
    spaceId: 'abcdef123456', rootSessionId: 'ses_root', botId: 'bot', projectId: 'project',
    hostDirectory: '/fixture/project', directory: '/spaces/abcdef123456/work', providerID: 'granted',
  },
};
const wireInput = z.object({
  prompt: z.string(), model: z.object({ id: z.string(), providerID: z.string(), variant: z.string().optional() }),
});
type Reply =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'catalog' }
  | { readonly kind: 'failure'; readonly error: Error }
  | { readonly kind: 'timeout' };
type FixtureState = {
  allowed: boolean;
  active: boolean;
  grantedModel: string;
  settings: SmallModelSettings;
  current: { target: BotWorkQueueTarget; goal: BotWorkGoal } | null;
  admissions: BotWorkGoalAttempt[];
  requests: Array<z.output<typeof wireInput> & { directory: string | null }>;
  replies: Reply[];
  afterClaim: () => Promise<void>;
  onRequest: () => void;
};

export async function fixture() {
  const dataDir = await fs.mkdtemp('/tmp/opencode/bot-goal-inference-');
  roots.push(dataDir);
  setUnavailableRetryDelaysForTest([0]);
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Host generation must not run'); }));
  const state: FixtureState = {
    allowed: true, active: true, grantedModel: 'flash',
    settings: {}, current: null, admissions: [], requests: [], replies: [],
    afterClaim: async () => {},
    onRequest: () => {},
  };
  const authorityOptions = {
    dataDir,
    withCurrentAccess: async <Result>(_target: BotWorkQueueTarget, attempt: BotWorkGoalAttempt, commit: () => Promise<Result>) => {
      state.admissions.push(attempt);
      if (!state.allowed || !state.active || attempt.providerID !== 'granted' || attempt.modelID !== state.grantedModel) {
        throw new BotServiceError('FIXTURE_ADMISSION_REFUSED', 'The current application selection is unavailable.');
      }
      const result = await commit();
      await state.afterClaim();
      return result;
    },
  };
  const authority = createBotWorkGoalAuthority(authorityOptions);
  const goal = await authority.register(target, {
    changeId: 'create', goalId: 'goal', inputDigest: botInputDigest({ objective: 'Finish the calculator' }), previousGeneration: null,
  });
  state.current = { target, goal };
  const location = { directory: target.capture.directory, project: { id: 'project', directory: target.capture.directory } };
  const client = OpenCode.make({
    baseUrl: 'http://captured-space.invalid',
    headers: { 'x-opencode-directory': encodeURIComponent(target.capture.directory) },
    fetch: async (input, init) => {
      const { body, ...options } = init ?? {};
      const request = new Request(input, body === undefined ? options : { ...options, body });
      switch (new URL(request.url).pathname) {
        case '/api/model': return Response.json({ location, data: [
          { id: 'flash', modelID: 'flash', providerID: 'granted', enabled: true,
            limit: { context: 8_000, output: 4_000 }, variants: [{ id: 'high' }] },
        ] });
        case '/api/agent/title': return Response.json({ location, data: { model: null } });
        case '/api/model/default': return Response.json({ location, data: { id: 'flash', providerID: 'granted' } });
        case '/api/experimental/generate/text': {
          const parsed = wireInput.parse(await request.json());
          state.requests.push({ ...parsed, directory: request.headers.get('x-opencode-directory') });
          state.onRequest();
          const reply = state.replies.shift() ?? { kind: 'text', text: 'criteria' };
          switch (reply.kind) {
            case 'text': return Response.json({ location, data: { text: reply.text } });
            case 'catalog': return Response.json({
              _tag: 'ModelNotFoundError', providerID: 'granted', modelID: 'flash',
            }, { status: 404 });
            case 'failure': throw reply.error;
            case 'timeout': return new Promise<Response>((_resolve, reject) => {
              request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true });
              request.signal.throwIfAborted();
            });
            default: return reply satisfies never;
          }
        }
        default: throw new Error(`Unexpected captured route ${request.url}`);
      }
    },
  });
  const backend = {
    client, readSettings: () => state.settings, readModelInfos: async () => (await client.model.list()).data,
  };
  const inference = (requestId = 'request', kind: 'fitting' | 'audit' | 'audit-fallback' = 'audit') =>
    createBotWorkGoalInference({
      operation: { target, goal, requestId, kind }, authority, backend,
      readCurrent: async () => state.allowed && state.active ? state.current : null,
    });
  return { state, authority, authorityOptions, goal, backend, inference };
}
