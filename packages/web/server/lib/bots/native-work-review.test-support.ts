import { z } from 'zod';
import { createOpenCodeClient } from '../openchamber-sessions/opencode-client.js';
import { BotServiceError } from './services/contracts.js';
import { autoReport, judgmentFixture } from './native-work-judgment.test-support.js';
import { createNativeWorkReview } from './native-work-review.js';
import type { NativeWorkReviewBackend } from './native-work-review.js';
import type { NativeWorkReviewCandidateSource } from './native-work-review-candidate.js';
import { createBotAdapterState } from './adapter-state.js';
import { nativeAssociationSchema } from './production-worktree-contracts.js';
import { snapshotSchema } from './runtime/input-contracts.js';
import { sha } from './services/contracts.js';
import type { BotWorkSessionBinding } from './work-sessions.js';

const createBody = z.object({
  id: z.string(), location: z.object({ directory: z.string() }),
  model: z.object({ providerID: z.string(), id: z.string(), variant: z.string().optional() }), agent: z.string().optional(),
  permissions: z.array(z.object({ action: z.string(), resource: z.string(), effect: z.enum(['allow', 'ask', 'deny']) })),
}).passthrough();
const promptBody = z.object({ id: z.string(), text: z.string() });
type Session = z.output<typeof createBody>;
type RecordValue = z.output<ReturnType<typeof z.json>>;
type ReviewState = {
  session: Session | null; records: RecordValue[];
  sent: number; created: number; busy: boolean; offline: boolean; admitted: boolean;
  acknowledgement: 'exact' | 'lost' | 'missing' | 'different';
  assigned: BotWorkSessionBinding | null; permittedAtInference: string[]; output: string | null;
  reviewedDiff: string; mutableCalculator: string;
};

/** Controlled native HTTP peer. Only the SDK and actual owners run application logic. */
export async function nativeReviewFixture() {
  const judgment = await judgmentFixture();
  judgment.state.current.candidate.snapshot.diff = [
    'diff --git a/src/calculator.ts b/src/calculator.ts',
    '--- a/src/calculator.ts', '+++ b/src/calculator.ts', '@@ -1 +1 @@',
    '-export function add(a, b) { return a - b; }',
    '+export function add(a, b) { return a + b; }',
  ].join('\n');
  const context = await judgment.owner.context(judgment.sessionId);
  // Independent host evidence storage. Later work edits never update this record.
  const sealed = createBotAdapterState({ dataDir: judgment.dataDir, name: 'controlled-sealed-calculator',
    schema: z.object({ resultSha: sha, association: nativeAssociationSchema, snapshot: snapshotSchema }).strict() });
  const sealedKey = { sessionId: judgment.sessionId, resultSha: context.candidate.resultSha };
  await sealed.write(sealedKey, { resultSha: context.candidate.resultSha,
    association: context.candidate.association, snapshot: context.candidate.snapshot });
  const state: ReviewState = {
    session: null,
    records: [],
    sent: 0, created: 0, busy: false, offline: false, admitted: true,
    acknowledgement: 'exact',
    assigned: null,
    permittedAtInference: [],
    output: null, reviewedDiff: '', mutableCalculator: 'export function add(a, b) { return a + b; }',
  };
  const client = createOpenCodeClient({
    baseUrl: 'http://controlled-calculator.test', directory: context.candidate.execution.directory,
    fetchImpl: async (url, init) => {
      if (state.offline) throw new Error('Controlled native backend is offline');
      const pathname = new URL(String(url)).pathname;
      const body: unknown = init?.body ? JSON.parse(String(init.body)) : null;
      if (init?.method === 'POST' && pathname === '/api/session') {
        const parsed = createBody.parse(body);
        state.session = parsed;
        state.created += 1;
        return Response.json({ data: parsed });
      }
      if (pathname === '/api/session/active') {
        return Response.json({ data: state.busy && state.session ? { [state.session.id]: { type: 'busy' } } : {} });
      }
      const session = state.session;
      if (!session) throw new Error(`No native session for ${pathname}`);
      switch (`${init?.method} ${pathname}`) {
        case `GET /api/session/${session.id}`:
          return Response.json({ data: session });
        case `POST /api/session/${session.id}/agent`:
          session.agent = z.object({ agent: z.string() }).parse(body).agent;
          return new Response(null, { status: 204 });
        case `GET /api/session/${session.id}/message`:
          return Response.json({ data: state.records });
        case `POST /api/session/${session.id}/prompt`: {
          const admitted = promptBody.parse(body);
          const effectFor = (action: string) => session.permissions.filter((rule) => rule.action === '*' || rule.action === action).at(-1)?.effect;
          // The synthetic reviewer can read the live file only if native policy allows it.
          state.permittedAtInference = ['read', 'grep', 'shell', 'apply_patch', 'subagent', 'openchamber_bot']
            .filter((action) => effectFor(action) === 'allow');
          state.reviewedDiff = z.object({ candidate: z.object({ snapshot: snapshotSchema }) })
            .parse(JSON.parse(admitted.text.slice(admitted.text.indexOf('\n') + 1))).candidate.snapshot.diff;
          state.sent += 1;
          state.records = [{ id: admitted.id, type: 'user', text: admitted.text, time: { created: 1 } }];
          switch (state.acknowledgement) {
            case 'lost': throw new Error('Controlled response loss after native admission');
            case 'missing': return Response.json({ data: {} });
            case 'different': return Response.json({ data: { id: 'msg_different123456' } });
            case 'exact': return Response.json({ data: { id: admitted.id } });
            default: state.acknowledgement satisfies never; throw new Error('Unknown acknowledgement');
          }
        }
        default: throw new Error(`Unexpected native request ${init?.method} ${pathname}`);
      }
    },
  });
  const backend: NativeWorkReviewBackend = {
    capture: { id: 'captured-calculator', ...context.candidate.execution },
    selection: { model: { providerID: 'controlled', modelID: 'calculator-review' }, agent: 'reader' },
    client,
    assertCurrent: async () => {
      if (!state.admitted) throw new BotServiceError('BOT_PROJECT_ACCESS_REQUIRED', 'Controlled current admission refused');
    },
    readWorkBinding: async (sessionId) => sessionId === judgment.sessionId ? judgment.state.current.work : state.assigned,
  };
  const candidateSource: NativeWorkReviewCandidateSource = {
    kind: 'host-diff', id: 'checked-calculator',
    read: async (request) => {
      const candidate = await sealed.read(request);
      if (!candidate) throw new BotServiceError('BOT_NATIVE_REVIEW_CANDIDATE_REQUIRED', 'The checked calculator candidate is unavailable');
      return candidate;
    },
  };
  const build = (replacement = backend) => createNativeWorkReview({ dataDir: judgment.dataDir, backend: replacement, candidateSource });
  const finish = (outcome: 'succeeded' | 'failed' | 'interrupted' = 'succeeded') => {
    if (state.output === null) {
      const source = state.permittedAtInference.includes('read') ? state.mutableCalculator : state.reviewedDiff.split('\n').filter((line) => line.startsWith('+')).join('\n');
      const reason = source.includes('return a + b') ? 'The sealed calculator adds its operands.' : 'The mutable calculator subtracts its operands.';
      state.output = ` \n${JSON.stringify({ ...autoReport, reason })}\n`;
    }
    state.records = [
      { id: 'msg_idle12345678', type: 'idle', outcome, time: { created: 3 } },
      { id: 'msg_assistant12345678', type: 'assistant', finish: 'stop', time: { created: 2, completed: 3 },
        model: { providerID: 'controlled', id: 'calculator-review' }, agent: 'reader',
        content: [{ type: 'text', text: state.output }] },
      ...state.records,
    ];
  };
  return { ...judgment, context, backend, candidateSource, sealed, sealedKey, build,
    current: judgment.state.current, state, review: build(), finish };
}
