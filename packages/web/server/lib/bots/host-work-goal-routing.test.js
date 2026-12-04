import { expect, it } from 'vitest';
import { hostWorkGoalFixture } from './host-work-queue.test-support.js';

it('keeps trailing-slash aliases under the same host goal owner', async () => {
  const f = await hostWorkGoalFixture();
  const metadata = `/api/openchamber/sessions/${f.sessionId}/metadata/`;

  const read = await f.api(metadata);
  const clear = await f.api(metadata, 'POST', { patch: { openchamber: { goal: null } } });
  const stop = await f.api(`/api/session/${f.sessionId}/interrupt/`, 'POST');

  expect(read.body.metadata.openchamber.goal.status).toBe('active');
  expect(clear.status).toBe(400);
  expect(stop).toEqual({ status: 200, body: { interrupted: true } });
  expect((await f.owner.read(f.sessionId)).goal.status).toBe('paused');
  expect(f.interrupts).toHaveLength(1);
  expect(f.state.sessions.get(f.sessionId).metadata.openchamber).toEqual({ retained: 'unchanged' });
});

it('refuses a different directory on a Space list before returning child goal metadata', async () => {
  const f = await hostWorkGoalFixture();
  const spaceId = f.state.spaces[0].id;

  const result = await f.api(`/api/spaces/${spaceId}/session`, 'GET', undefined, {
    directory: `${f.directory}/src`,
  });

  expect(result).toEqual({ status: 403, body: { code: 'BOT_WORK_SCOPE_MISMATCH' } });
});

it('preserves exact registered archive inspection without authorizing archived goal controls', async () => {
  const f = await hostWorkGoalFixture();
  const directory = '/fixture/archived-calculator';
  const session = { ...f.state.sessions.get(f.sessionId), location: { directory },
    metadata: { archive: { retained: true } }, time: { created: 1, archived: 2 } };
  f.archived.set(f.sessionId, session);
  f.state.spaceGranted = false;

  const read = await f.api(`/api/session/${f.sessionId}`, 'GET', undefined, { directory });
  const wrong = await f.api(`/api/session/${f.sessionId}`, 'GET', undefined, { directory: `${directory}/other` });
  const pause = await f.api(`/api/openchamber/sessions/${f.sessionId}/metadata`, 'POST',
    { patch: { openchamber: { goal: { status: 'paused' } } } }, { directory });
  const stop = await f.api(`/api/session/${f.sessionId}/interrupt`, 'POST', undefined, { directory });

  expect(read).toEqual({ status: 200, body: { data: session } });
  expect([wrong.status, pause.status, stop.status]).toEqual([403, 403, 403]);
  expect(f.interrupts).toEqual([]);
});
