import { afterEach, expect, it, vi } from 'vitest';
import { fixture } from './host-split.test-support.js';

afterEach(() => vi.useRealTimers());

it.each(['grant revoked', 'project moved', 'Space unavailable', 'native identity changed', 'main replaced'])(
  'rechecks captured source authority between status and messages when %s',
  async (change) => {
    const f = await fixture();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { outcome } = await f.start();
    await f.host.start();
    await f.host.splitMain.drain();
    const { value } = await outcome;
    f.state.active = {};
    f.state.messages = [
      { id: 'idle_done', type: 'idle', outcome: 'succeeded', time: { created: 2 } },
      { id: 'msg_answer', type: 'assistant', content: [{ type: 'text', text: 'Private answer.' }], time: { created: 1 } },
    ];
    const changed = Promise.withResolvers();
    f.state.afterRequest = async (route) => {
      if (route !== 'GET /api/session/active') return;
      switch (change) {
        case 'grant revoked': await f.updateBot((bot) => ({ ...bot, projects: {} })); break;
        case 'project moved': f.h.state.projects = [{ ...f.project, path: `${f.project.path}-moved` }]; break;
        case 'Space unavailable': f.state.available = false; break;
        case 'native identity changed': f.state.sessions.get(value.sessionId).location.directory = '/spaces/000000000000/elsewhere'; break;
        case 'main replaced':
          f.sessions.get(f.main.sessionId).time = { archived: 10 };
          await f.host.splitMain.ensure(f.bot.id);
          break;
        default: throw new Error(`Unexpected fixture change ${change}`);
      }
      changed.resolve();
    };
    const reads = f.state.requests.length;

    await vi.advanceTimersByTimeAsync(500);
    await changed.promise;
    await f.results.stop();

    expect(f.state.requests.slice(reads).filter(({ path }) => path.includes('/message'))).toEqual([]);
    expect(f.results.pending()).toMatchObject([{ sessionId: value.sessionId, parentSessionId: f.main.sessionId }]);
    expect(f.syntheticAttempts).toEqual([]);
    expect(f.h.records.size).toBe(0);
  },
);

it('refuses a resuming main delivery after its current Bot permission is withdrawn during archive lookup', async () => {
  const f = await fixture();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { outcome } = await f.start();
  await f.host.start();
  await f.host.splitMain.drain();
  const { value } = await outcome;
  f.state.active = {};
  f.state.messages = [
    { id: 'idle_done', type: 'idle', outcome: 'succeeded', time: { created: 2 } },
    { id: 'msg_answer', type: 'assistant', content: [{ type: 'text', text: 'Private answer.' }], time: { created: 1 } },
  ];
  const revoked = Promise.withResolvers();
  f.controls.afterExecution = async (operation) => {
    if (operation !== 'main-read') return;
    await f.updateBot((bot) => ({ ...bot, enabled: false }));
    revoked.resolve();
  };

  await vi.advanceTimersByTimeAsync(500);
  await revoked.promise;
  await f.results.stop();

  expect(f.syntheticAttempts).toEqual([]);
  expect(f.results.pending()).toMatchObject([{
    sessionId: value.sessionId, parentSessionId: f.main.sessionId, messageId: expect.stringMatching(/^msg_/),
  }]);
});
