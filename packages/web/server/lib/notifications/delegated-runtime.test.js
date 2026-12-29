import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNotificationTriggerRuntime } from './runtime.js';

afterEach(() => vi.unstubAllGlobals());

describe('notification trigger delegated transport', () => {
  it('reads session ancestry and goal-settle names through the injected authenticated transport', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ data: { id: 'ses_1', title: 'Agent session', parentID: 'ses_parent' } }));
    const sendPushToAllUiSessions = vi.fn(async () => {});
    const runtime = createNotificationTriggerRuntime({
      buildOpenCodeUrl: (route) => `http://agent${route}`,
      getOpenCodeAuthHeaders: () => ({}), fetchImpl, sendPushToAllUiSessions,
    });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('raw fetch is forbidden'); }));
    await expect(runtime.isSubagentSession('ses_1', '/agent/repo')).resolves.toBe(true);
    await runtime.sendGoalSettlePush({ sessionId: 'ses_1', directory: '/agent/repo', status: 'complete', title: 'Done', body: 'Finished' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sendPushToAllUiSessions.mock.calls[0][0].data.sessionName).toBe('Agent session');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('hands a settled goal from an agent server to the front door without the owner preferences', async () => {
    const broadcastUiNotification = vi.fn();
    const runtime = createNotificationTriggerRuntime({
      buildOpenCodeUrl: (route) => `http://agent${route}`, getOpenCodeAuthHeaders: () => ({}),
      fetchImpl: async () => Response.json({ data: { id: 'ses_1', title: 'Agent session' } }),
      readSettingsFromDisk: async () => ({}), deliveredByFrontDoor: true,
      emitDesktopNotification: () => false, broadcastUiNotification, sendPushToAllUiSessions: async () => {}, sendApnsToAllUiSessions: async () => {},
    });
    await runtime.notifyGoalSettled({ sessionId: 'ses_1', directory: '/agent/repo', status: 'blocked', goal: { objective: 'Ship it', statusReason: 'no access' } });
    expect(broadcastUiNotification).toHaveBeenCalledTimes(1);
    const [payload] = broadcastUiNotification.mock.calls[0];
    expect(payload).toMatchObject({ kind: 'goal', sessionId: 'ses_1', directory: '/agent/repo', tag: 'goal-ses_1' });
    // Only the clients know whether the owner wants notices while a page is in front.
    expect(payload).not.toHaveProperty('requireHidden');
  });
});
