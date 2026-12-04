import fs from 'node:fs/promises';
import { afterEach, expect, it } from 'vitest';
import { createWorkQueueCompositionFixture } from './work-queue.composition.test-support.js';

const fixtures = [];
afterEach(async () => { for (const f of fixtures.splice(0)) await f.close(); });
const fixture = async () => {
  const f = await createWorkQueueCompositionFixture();
  fixtures.push(f);
  return f;
};
const input = (text) => ({ content: text, text, attachments: [], context: [],
  sendConfig: { providerID: 'test', modelID: 'next', agent: 'plan', variant: 'high' } });
const enqueue = (f, text, extra = {}) => f.request('/items', 'POST', {
  directory: f.spaceDirectory, item: { ...input(text), ...extra },
});

it('routes Space-addressed composer management and delayed delivery through the retained native work owner', async () => {
  const f = await fixture();
  const [first, second, third] = await Promise.all(['first', 'second', 'third'].map((text) => enqueue(f, text)));
  expect([first.status, second.status, third.status]).toEqual([200, 200, 200]);
  const ids = [third.body.itemId, first.body.itemId, second.body.itemId];
  expect((await f.request('/order', 'PUT', { itemIds: ids })).body.session.items.map((item) => item.id)).toEqual(ids);
  expect((await f.request(`/items/${first.body.itemId}`, 'DELETE')).body.queueOwner).toBe('bot-work');
  expect((await f.request(`/items/${second.body.itemId}/take`, 'POST')).body.item.text).toBe('second');
  const read = await f.request();
  expect(read.body).toMatchObject({ queueOwner: 'bot-work', spaceId: f.spaceId,
    session: { directory: f.spaceDirectory, queueOwner: 'bot-work', items: [{ id: third.body.itemId }] } });
  const retained = await f.owner.forSession(f.work.sessionId);
  expect(await f.owner.forSpace(f.spaceId)).toBe(retained);
  const ordinary = await f.child.enqueue('ses_ordinary', f.spaceDirectory, input('ordinary'));
  const snapshot = await f.request('snapshot');
  expect(snapshot.body.sessions.map((session) => session.items[0].id)).toEqual([ordinary.itemId]);
  expect(snapshot.body.work.sessions[0]).toMatchObject({ sessionId: f.work.sessionId, queueOwner: 'bot-work' });
  const delivered = f.nextUpdate((event) => event.properties.session.sessionId === f.work.sessionId && !event.properties.session.items.length);

  await f.idle();
  const update = await delivered;
  await retained.drain();

  expect(f.prompts.filter((prompt) => prompt.sessionId === f.work.sessionId).map((prompt) => prompt.text)).toEqual(['Read the project.', 'third']);
  expect(f.records.get(f.work.sessionId).model).toEqual({ providerID: 'test', id: 'next', variant: 'high' });
  expect(f.state.syncs).toEqual([{ sessionId: f.work.sessionId, directory: f.spaceDirectory }]);
  expect(update.properties).toMatchObject({ queueOwner: 'bot-work', spaceId: f.spaceId, session: { queueOwner: 'bot-work', directory: f.spaceDirectory } });
  expect(f.child.snapshot().sessions[0].items.map((item) => item.text)).toEqual(['ordinary']);
  expect(f.hostRequests.some((request) => request.path.includes(f.work.sessionId))).toBe(false);
  f.state.running = false;
  expect((await f.request('snapshot', 'GET', undefined, { spaceId: '111111111111' })).status).toBe(418);
});

it.each(['offline', 'malformed'])('refuses the complete dual-owner snapshot when the child is %s and recovers persisted work', async (failure) => {
  const f = await fixture();
  const admitted = await enqueue(f, 'survives outage');
  const before = await f.request('snapshot');
  f.state.snapshot = failure;

  const failed = await f.request('snapshot');
  f.spaces[0].state = 'exited';
  await f.reopen();

  expect(failed.status).toBe(502);
  expect(failed.body.work).toBeUndefined();
  expect((await f.request()).body.session.items.map((item) => item.id)).toEqual([admitted.body.itemId]);
  expect((await f.request('snapshot')).status).toBe(503);
  f.spaces[0].state = 'running';
  f.state.snapshot = 'ready';
  const recovered = await f.request('snapshot');
  expect(recovered.body.work).toEqual(before.body.work);
  const delivered = f.nextUpdate((event) => !event.properties.session.items.length);
  await f.idle();
  await delivered;
  expect(f.prompts.filter((prompt) => prompt.text === 'survives outage')).toHaveLength(1);
});

it('rechecks current Bot access after waiting and retains management while access is revoked', async () => {
  const f = await fixture();
  const admitted = await enqueue(f, 'held by authority');
  await f.editBot({ projects: {} });
  const owner = await f.owner.forSession(f.work.sessionId);
  const failed = f.nextUpdate((event) => event.properties.session.sendingId === null);
  await f.idle();
  await failed;
  await owner.drain();

  expect(f.prompts.filter((prompt) => prompt.text === 'held by authority')).toEqual([]);
  expect((await f.request(`/items/${admitted.body.itemId}`, 'DELETE')).body.session.items).toEqual([]);
});

it('refuses mismatched captures and leaves goal content queued without activating a child goal route', async () => {
  const f = await fixture();
  expect((await f.request('/items', 'POST', { directory: f.spaceDirectory, item: input('wrong') }, { spaceId: '111111111111' })).status).toBe(403);
  expect((await f.request('/items', 'POST', { directory: '/elsewhere', item: input('wrong') })).status).toBe(409);
  expect((await f.request('/items', 'POST', { directory: f.spaceDirectory, item: input('wrong') }, { token: false })).status).toBe(401);
  const admitted = await enqueue(f, 'goal remains pending', { goal: { objective: 'Finish', tokenBudget: 100 } });
  const failed = f.nextUpdate((event) => event.properties.session.sendingId === null);

  await f.idle();
  await failed;
  await (await f.owner.forSession(f.work.sessionId)).drain();

  expect(f.prompts.filter((prompt) => prompt.text === 'goal remains pending')).toEqual([]);
  expect(f.records.get(f.work.sessionId).metadata.openchamber.goal).toBeUndefined();
  expect((await f.request()).body.session.items[0]).toMatchObject({ id: admitted.body.itemId, goal: { objective: 'Finish', tokenBudget: 100 } });
});

it('refuses a second child owner without hiding pending messages from either snapshot', async () => {
  const f = await fixture();
  await enqueue(f, 'host owned');
  const child = await f.child.enqueue(f.work.sessionId, f.spaceDirectory, input('pre-existing child owned'));

  const snapshot = await f.request('snapshot');

  expect(snapshot).toMatchObject({ status: 409, body: { code: 'BOT_WORK_QUEUE_CHILD_OWNED' } });
  expect((await f.request()).body.session.items.map((item) => item.text)).toEqual(['host owned']);
  expect(f.child.sessionSnapshot(f.work.sessionId).items.map((item) => item.id)).toEqual([child.itemId]);
});

it('joins pending captured delivery and persistence before shutdown permits transport teardown', async () => {
  const f = await fixture();
  const admitted = await enqueue(f, 'pending at shutdown');
  const gate = Promise.withResolvers();
  const knowledge = Promise.withResolvers();
  f.state.knowledgeGate = gate.promise;
  f.state.onKnowledge = knowledge.resolve;
  await f.idle();
  await knowledge.promise;

  let drained = false;
  const stop = f.owner.stop().then(() => { drained = true; });
  try {
    await expect(f.owner.forSpace(f.spaceId)).rejects.toMatchObject({ code: 'BOT_WORK_QUEUE_STOPPED' });
    expect(drained).toBe(false);
  } finally { gate.resolve(); }
  await stop;

  const persisted = JSON.parse(await fs.readFile(`${f.root}/bots/work-queues/${f.spaceId}/message-queue.json`, 'utf8'));
  expect(persisted.sessions[f.work.sessionId].items.map((item) => item.id)).toEqual([admitted.body.itemId]);
  expect(f.prompts.filter((prompt) => prompt.text === 'pending at shutdown')).toEqual([]);
});

it.each([false, 'malformed'])('retains work when the child knowledge acknowledgement is %s', async (acknowledgement) => {
  const f = await fixture();
  const admitted = await enqueue(f, 'requires synchronized knowledge');
  f.state.knowledge = acknowledgement;
  const failed = f.nextUpdate((event) => event.properties.session.sendingId === null);

  await f.idle();
  await failed;
  await (await f.owner.forSession(f.work.sessionId)).drain();

  expect(f.prompts.filter((prompt) => prompt.text === 'requires synchronized knowledge')).toEqual([]);
  expect((await f.request()).body.session.items[0].id).toBe(admitted.body.itemId);
});
