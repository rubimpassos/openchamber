import { afterEach, expect, it, vi } from 'vitest';
import { deliver, open } from './host-split-work-queue.test-support.js';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

it('direct Stop pauses and interrupts an active split goal', async () => {
  const f = await open();
  const activeProjection = f.next('native', (event) =>
    event.payload.type === 'session.metadata.updated' && event.payload.data?.sessionID === f.sessionId);
  await deliver(f);
  await activeProjection;
  const active = await f.readGoal().then((response) => response.json());
  expect(active.data.metadata.openchamber.goal.status).toBe('active');
  f.state.active[active.data.id] = { type: 'busy' };
  const stopped = await f.request(`/api/spaces/${f.space.id}/session/${f.sessionId}/interrupt`, {
    method: 'POST', directory: f.space.directory,
  });
  expect(stopped.status).toBe(200);
  expect(await stopped.json()).toEqual({ interrupted: true });
  const paused = await f.readGoal().then((response) => response.json());
  expect(paused.data.metadata.openchamber.goal).toMatchObject({
    id: active.data.metadata.openchamber.goal.id, status: 'paused',
  });
});
