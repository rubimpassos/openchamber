import { vi } from 'vitest';
import { isFunction } from '../shared/guards.js';

export const SESSION_ID = 'ses_parent';

export const activeGoal = (extra = {}) => ({
  id: 'goal_1',
  objective: 'Finish the task',
  status: 'active',
  turnsUsed: 0,
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

// A fake v2 HTTP boundary. Every request is answered in memory.
// Without `jobs` it is an OpenCode before 2.2.6, which has no job list.
export const v2OpenCode = ({ messages, active = {}, childPages = [[]], childrenStatus = 200, shells = [], shellStatus = 200, jobs, sessionRead = async () => {}, messageRead = async () => {}, sessionRecord = {} }) => {
  const calls = [];
  const json = (data, status = 200) => new Response(JSON.stringify({ location: { directory: '/repo' }, data }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null });
    // Real shape: `{ data }` without a `location`, unlike directory-scoped routes.
    if (url.pathname === '/api/session/active') return Response.json({ data: isFunction(active) ? await active() : active });
    if (url.pathname === '/api/session') {
      // Children of the parent, cursor paged: the first page is selected by
      // `parentID`, later ones by the cursor alone.
      const index = url.searchParams.has('cursor') ? Number(url.searchParams.get('cursor').replace('page-', '')) : 0;
      if (index === 0 && url.searchParams.get('parentID') !== SESSION_ID) return json({ data: [], cursor: {} });
      const data = childPages[index] ?? [];
      const next = index + 1 < childPages.length ? { next: `page-${index + 1}` } : {};
      return json({ data, cursor: next }, childrenStatus);
    }
    if (url.pathname === '/api/shell') return json(shells, shellStatus);
    if (url.pathname === '/api/experimental/job') {
      if (jobs === undefined) return new Response(null, { status: 404 });
      return Response.json({ data: isFunction(jobs) ? jobs() : jobs });
    }
    if (url.pathname.endsWith('/message')) {
      await messageRead();
      return json({ data: [...messages].reverse(), cursor: null });
    }
    if (url.pathname === `/api/session/${SESSION_ID}/prompt` && init.method === 'POST') {
      return json({ id: 'msg_continuation', sessionID: SESSION_ID, type: 'user', time: { created: Date.now() }, payload: JSON.parse(init.body), delivery: 'steer' });
    }
    if (url.pathname === `/api/session/${SESSION_ID}`) {
      await sessionRead();
      return json({ id: SESSION_ID, location: { directory: '/repo' }, ...sessionRecord });
    }
    if (url.pathname.startsWith('/api/session/')) {
      const id = decodeURIComponent(url.pathname.slice('/api/session/'.length));
      const record = childPages.flat().find((item) => item.id === id);
      return json(record ?? {}, record ? childrenStatus : 404);
    }
    return json({});
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchImpl: fetchMock };
};

export const assistantRecord = (overrides = {}) => ({
  id: 'msg_a1',
  sessionID: SESSION_ID,
  type: 'assistant',
  agent: 'build',
  model: { providerID: 'anthropic', id: 'claude-sonnet-5' },
  content: [{ type: 'text', text: 'Done with step one.' }],
  finish: 'stop',
  tokens: { input: 100, output: 50, reasoning: 0, cache: { read: 20, write: 0 } },
  time: { created: 10, completed: 20 },
  ...overrides,
});
