import fs from 'node:fs/promises';
import { afterEach, expect, it } from 'vitest';
import { createWorkQueueFixture, queued, CAPTURE, ROOT, AUXILIARY } from './work-queue.test-support.js';

const fixtures = [];
afterEach(async () => { for (const fixture of fixtures.splice(0)) await fixture.close(); });
const fixture = async () => {
  const value = await createWorkQueueFixture();
  fixtures.push(value);
  return value;
};

it('waits while busy and delivers the captured prompt, files and agent mention in its Space', async () => {
  const f = await fixture();
  const owner = await f.open();
  const file = { id: 'image', filename: 'diagram.png', mimeType: 'image/png', size: 3,
    source: 'local', dataUrl: 'data:image/png;base64,YWJj', agentPath: `${CAPTURE.directory}/diagram.png` };
  const checked = f.next('activity-read');
  await owner.enqueue(ROOT, CAPTURE.directory, queued({ attachments: [file], agentMention: 'reviewer' }));
  await checked;
  await owner.drain();
  expect(f.state.writes).toEqual([]);
  f.state.sessions.get(ROOT).model = { providerID: 'fixture', id: 'changed-after-queue' };

  const delivered = f.delivered();
  await f.idle();
  await delivered;
  await owner.drain();

  expect(f.state.sessions.get(ROOT).messages).toEqual([{
    type: 'user', text: 'Continue the task',
    files: [{ uri: file.dataUrl, name: file.agentPath }], agents: [{ name: 'reviewer' }],
    model: { providerID: 'fixture', id: 'captured', variant: 'high' }, agent: 'build',
  }]);
  expect((await fs.stat(f.queueFile)).mode & 0o777).toBe(0o600);
});

it('prepares knowledge and a goal inside the Space before delivering a command with its context', async () => {
  const f = await fixture();
  const owner = await f.open({ start: false });
  const metadata = { openchamberContext: { text: 'Review request', kind: 'fixture' } };
  const file = { id: 'text', filename: 'notes.txt', mimeType: 'text/plain', size: 3,
    source: 'local', dataUrl: 'data:text/plain;base64,YWJj' };
  const objective = 'Review this plan. '.repeat(500).trim();
  const admitted = await owner.enqueue(ROOT, CAPTURE.directory, queued({ text: '/review src',
    attachments: [file], context: [{ kind: 'context', text: 'Attached context', metadata }],
    goal: { objective, tokenBudget: 5_000 } }));
  f.state.sessions.get(ROOT).busy = false;
  const delivered = f.delivered();

  owner.start();
  await delivered;
  await owner.drain();

  const session = f.state.sessions.get(ROOT);
  expect(session.knowledge).toBe(true);
  expect(session.goal).toEqual({ sessionID: ROOT, directory: CAPTURE.directory, objective,
    tokenBudget: 5_000, providerID: 'fixture', modelID: 'captured', operationId: `queue:${admitted.itemId}` });
  expect([...session.synthetics.values()].filter((entry) => entry.metadata)).toEqual([
    { id: expect.any(String), text: 'Attached context', resume: false, metadata },
  ]);
  expect(session.synthetics.size).toBe(2);
  expect(session.messages).toEqual([{
    type: 'user', text: 'Reviewed: src', files: [{ uri: file.dataUrl, name: 'notes.txt' }], agents: [],
    model: { providerID: 'fixture', id: 'captured', variant: 'high' }, agent: 'build',
  }]);
});

it.each(['outage', 'revoked'])('restores pending items and retains them during %s until the owner can dispatch again', async (failure) => {
  const f = await fixture();
  const first = await f.open({ start: false });
  const input = queued({ text: 'Persisted follow-up', goal: { tokenBudget: null } });
  const admitted = await first.enqueue(ROOT, CAPTURE.directory, input);
  await first.stop();
  if (failure === 'outage') f.state.ready = false;
  else f.state.granted = false;
  f.state.sessions.get(ROOT).busy = false;
  const retry = f.next(failure === 'outage' ? 'space-unavailable' : 'admission-refused');

  const restored = await f.open();
  await retry;
  await restored.drain();

  expect((await restored.sessionSnapshot(ROOT)).items.map((item) => item.id)).toEqual([admitted.itemId]);
  expect(f.state.sessions.get(ROOT).messages).toEqual([]);
  expect(JSON.parse(await fs.readFile(f.queueFile, 'utf8')).sessions[ROOT].items[0]).toMatchObject({
    id: admitted.itemId, text: input.text, sendConfig: input.sendConfig, goal: input.goal,
  });
  f.state.ready = true;
  f.state.granted = true;
  const delivered = f.delivered();
  await f.reconnect();
  await delivered;
  await restored.drain();
  expect(f.state.sessions.get(ROOT).messages.map((message) => message.text)).toEqual([input.text]);
}, 15_000);

it('retains the item when project access changes after the model write and before its prompt', async () => {
  const f = await fixture();
  const owner = await f.open({ start: false });
  const admission = await owner.enqueue(ROOT, CAPTURE.directory, queued());
  f.state.sessions.get(ROOT).busy = false;
  f.state.revokeAfterModel = true;
  const refused = f.next('admission-refused');

  owner.start();
  await refused;
  await owner.drain();

  expect(f.state.writes).toEqual(['model']);
  expect(f.state.sessions.get(ROOT).messages).toEqual([]);
  expect((await owner.sessionSnapshot(ROOT)).items.map((item) => item.id)).toEqual([admission.itemId]);
});

it('delegates current dispatch admission to a captured transport', async () => {
  const f = await fixture();
  f.state.dispatchAdmission = 'captured';
  const owner = await f.open({ start: false });
  const admission = await owner.enqueue(ROOT, CAPTURE.directory, queued());
  f.state.sessions.get(ROOT).busy = false;
  f.state.revokeAfterModel = true;
  const refused = f.next('admission-refused');

  owner.start();
  await refused;
  await owner.drain();

  expect(f.state.writes).toEqual(['model']);
  expect(f.state.admissions).toBe(0);
  expect(f.state.transportAdmissions).toBe(2);
  expect((await owner.sessionSnapshot(ROOT)).items.map((item) => item.id)).toEqual([admission.itemId]);
});

it('manages captured root and auxiliary queues without transport or inference admission while unavailable', async () => {
  const f = await fixture();
  const owner = await f.open({ start: false });
  f.state.ready = false;
  f.state.granted = false;
  const original = { mimeType: 'application/pdf', dataUrl: 'data:application/pdf;base64,YWJj' };
  const attachment = { id: 'note', filename: 'manual.pdf', mimeType: 'text/plain', size: 3,
    source: 'local', dataUrl: 'data:text/plain;base64,YWJj', original };
  const a = await owner.enqueue(ROOT, CAPTURE.directory, queued({ content: 'first', attachments: [attachment] }));
  const b = await owner.enqueue(ROOT, CAPTURE.directory, queued({ content: 'second' }));
  const child = await owner.enqueue(AUXILIARY, CAPTURE.directory, queued({ content: 'auxiliary' }));

  const reordered = await owner.reorder(ROOT, [b.itemId, a.itemId]);
  const taken = await owner.take(ROOT, a.itemId);
  const removed = await owner.remove(ROOT, b.itemId);
  const all = await owner.takeAll(AUXILIARY);
  const cleared = await owner.clear(ROOT);

  expect(reordered.session.items.map((item) => item.content)).toEqual(['second', 'first']);
  expect(taken.item.attachments[0].original).toEqual(original);
  expect(removed.session).toMatchObject({ directory: CAPTURE.directory, items: [], sendingId: null });
  expect(all.items.map((item) => item.id)).toEqual([child.itemId]);
  expect(cleared.session.items).toEqual([]);
  expect(f.state.writes).toEqual([]);
  expect(f.state.admissions).toBe(0);
});

it('keeps a saved Space queue bound to its original work root after reconstruction', async () => {
  const f = await fixture();
  const owner = await f.open({ start: false });
  await owner.enqueue(ROOT, CAPTURE.directory, queued());
  await owner.stop();

  await expect(f.open({ capture: { ...CAPTURE, rootSessionId: 'ses_other_root' } }))
    .rejects.toMatchObject({ code: 'BOT_WORK_QUEUE_CAPTURE_CHANGED' });

  const restored = await f.open({ start: false });
  expect((await restored.sessionSnapshot(ROOT)).items.map((item) => item.text)).toEqual(['Continue the task']);
  expect(f.state.writes).toEqual([]);
});

it('keeps goal content queued when Space goal preparation fails', async () => {
  const f = await fixture();
  const owner = await f.open({ start: false });
  const goal = { objective: 'Finish the task', tokenBudget: 500 };
  const admitted = await owner.enqueue(ROOT, CAPTURE.directory, queued({ goal }));
  f.state.sessions.get(ROOT).busy = false;
  f.state.goalAvailable = false;
  const failed = f.next('goal-unavailable');

  owner.start();
  await failed;
  await owner.drain();

  const session = f.state.sessions.get(ROOT);
  expect(session.goal).toBeNull();
  expect(session.synthetics.size).toBe(0);
  expect(session.messages).toEqual([]);
  expect((await owner.sessionSnapshot(ROOT)).items).toEqual([
    expect.objectContaining({ id: admitted.itemId, goal }),
  ]);
});

it('stops an enqueue waiting on its private binding before shutdown finishes', async () => {
  const f = await fixture();
  const owner = await f.open({ start: false });
  const gate = Promise.withResolvers();
  f.state.bindingReadGate = gate.promise;
  const pending = owner.enqueue(ROOT, CAPTURE.directory, queued());

  const stopped = owner.stop();
  gate.resolve();
  await expect(pending).rejects.toMatchObject({ code: 'BOT_WORK_QUEUE_STOPPED' });
  await stopped;

  expect(owner.snapshot().sessions).toEqual([]);
  expect(f.state.writes).toEqual([]);
});

it('preserves busy then idle event order while a private binding read is delayed', async () => {
  const f = await fixture();
  const owner = await f.open();
  const checked = f.next('activity-read');
  await owner.enqueue(ROOT, CAPTURE.directory, queued());
  await checked;
  await owner.drain();
  const gate = Promise.withResolvers();
  f.state.bindingReadGate = gate.promise;
  const busy = f.status(ROOT, 'busy');
  f.state.bindingReadGate = Promise.resolve();
  const delivered = f.delivered();

  await f.idle();
  gate.resolve();
  await busy;
  await delivered;
  await owner.drain();

  expect(f.state.sessions.get(ROOT).messages.map((message) => message.text)).toEqual(['Continue the task']);
}, 15_000);

it('delivers a queued goal after the captured Space idle event is normalized to global', async () => {
  const f = await fixture();
  const owner = await f.open();
  const checked = f.next('activity-read');
  const admitted = await owner.enqueue(ROOT, CAPTURE.directory, queued({
    goal: { objective: 'Finish the task', tokenBudget: null },
  }));
  await checked;
  await owner.drain();
  const delivered = f.delivered();

  await f.idle(ROOT, CAPTURE.spaceId, 'global');
  await delivered;
  await owner.drain();

  const session = f.state.sessions.get(ROOT);
  expect(session.goal).toMatchObject({
    sessionID: ROOT, directory: CAPTURE.directory, operationId: `queue:${admitted.itemId}`,
  });
  expect(session.messages.map((message) => message.text)).toEqual(['Continue the task']);
}, 15_000);
