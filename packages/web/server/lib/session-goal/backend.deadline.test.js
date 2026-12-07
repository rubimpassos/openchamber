import { afterEach, expect, it, vi } from 'vitest';

import { createGoalBackend } from './backend.js';

afterEach(() => vi.restoreAllMocks());

it('reads the scoped message when owner preflight exhausts its request timeout', async () => {
  const controllers = new Map();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
    const controller = new AbortController();
    controllers.set(controller.signal, controller);
    return controller.signal;
  });
  const backend = createGoalBackend({
    executionBackend: {
      buildOpenCodeUrl: (route) => `http://space.invalid${route}`,
      getOpenCodeAuthHeaders: () => ({}),
      fetchImpl: async (_url, init) => {
        const controller = controllers.get(init.signal);
        controller?.abort(new DOMException('Owner preflight exhausted the request timeout', 'TimeoutError'));
        init.signal?.throwIfAborted();
        return Response.json({ data: [{ id: 'msg_tail' }] });
      },
      readObjective: async () => null,
      listRecoverySessions: async () => [],
    },
  });

  await expect(backend.request('/api/session/ses_root/message', { directory: '/spaces/space/project' }))
    .resolves.toEqual([{ id: 'msg_tail' }]);
});
