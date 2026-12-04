import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { fixture as executionFixture, cleanups } from '../agent-server/bot-service-main.test-support.js';
import { createBotExecutionOwner } from './agent-execution-owner.js';
import { createBotMainExecutionHandlers } from './agent-execution-main.js';
import { createBotMainCreateInbox } from './main-create-inbox.js';
import { createOwnerBotMainSessions } from './owner-main-sessions.js';
import { createOwnerBotMainCreate } from './owner-main-create.js';
import { OpenChamberControlError } from '../openchamber-control/error.js';
import { botBoundaryError } from '../agent-server/bot-service-contract.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';

const fixture = async (onPending = () => {}) => {
  const f = await executionFixture({ configureExecution: ({ root }) => ({
    readSettings: async () => ({ projects: [
      { id: 'selected', path: path.join(root, 'project') }, { id: 'work', path: path.join(root, 'work') },
    ] }),
  }) });
  const target = { id: 'work', path: path.join(f.root, 'work') };
  await fs.mkdir(target.path);
  const projects = [f.project, target]; f.bot.projects[target.id] = 'read';
  const dataDir = path.join(f.root, 'owner');
  const owners = { dataDir, upstream: f.upstream,
    readBot: async (id) => id === f.bot.id ? f.bot : null,
    listProjects: async () => projects, select: async () => f.request.capture.selection, now: () => 100 };
  const mains = createOwnerBotMainSessions(owners);
  const main = await mains.ensure(f.bot.id);
  const wake = Promise.withResolvers();
  const executionOwner = createBotExecutionOwner(f.deps);
  cleanups.push(async () => { await executionOwner.gateway.stop(); await executionOwner.artifacts.capture.flush(); });
  const inbox = createBotMainCreateInbox(executionOwner, { onPending: (event) => { wake.resolve(event); onPending(event); } });
  const handlers = createBotMainExecutionHandlers(executionOwner, inbox);
  f.controls.reply = (operation, input) => handlers[operation](input);
  const caller = { sessionId: main.sessionId, callId: 'call_create' };
  const parameters = { projectId: target.id, prompt: 'Read this fixture.', model: 'test/model', agent: 'build' };
  const result = { sessionId: 'ses_work', directory: target.path, projectId: target.id,
    promptDispatched: true, dispatchedAsCommand: false,
    resultDelivery: { status: 'pending', note: 'The native result will return to the main.' } };
  const calls = [];
  const controls = { create: async () => result };
  const file = path.join(dataDir, 'bots/main-create-receipts', `${digestMutationInput(caller)}.json`);
  const build = () => createOwnerBotMainCreate({ ...owners, mains: createOwnerBotMainSessions(owners),
    create: async (admission, call) => {
      const { sessionId, callId } = admission.request;
      const receiptFile = path.join(dataDir, 'bots/main-create-receipts', `${digestMutationInput({ sessionId, callId })}.json`);
      const receipt = JSON.parse(await fs.readFile(receiptFile, 'utf8'));
      expect(receipt).toMatchObject({ state: 'dispatching', request: { sessionId, callId, parameters } });
      calls.push(structuredClone(admission));
      return controls.create(admission, call);
    } });
  const start = (input = parameters, identity = caller) => {
    const controller = new AbortController();
    const running = inbox.request(identity, input, { signal: controller.signal });
    const handled = running.then(() => undefined, wake.reject);
    cleanups.push(async () => { controller.abort(new Error('Fixture stopped')); await handled; });
    return running;
  };
  return { ...f, dataDir, mains, main, inbox, file, target, projects, caller, parameters, result, calls,
    controls: f.controls, creation: controls, build, start, wake: wake.promise, handlers };
};

it.each([false, true])('executes an admitted call once with exact parameters and preserves native partial failure %s', async (partial) => {
  const f = await fixture();
  if (partial) Object.assign(f.result, { promptDispatched: false, promptError: 'Controlled native dispatch failure',
    resultDelivery: { status: 'not-scheduled', reason: 'The native prompt was not dispatched.' } });
  const waiting = f.start(); await f.wake;

  await Promise.all([f.build().pull(f.bot.id), f.build().pull(f.bot.id)]);

  expect(await waiting).toEqual(f.result);
  expect(f.calls).toHaveLength(1);
  expect(f.calls[0].request).toEqual({ ...f.caller, main: (await f.mains.readyCaptures())[0], parameters: f.parameters });
  expect(f.calls[0].bot.id).toBe(f.bot.id);
  expect(f.calls[0].project).toEqual(f.target);
  expect(f.calls[0].request.parameters).not.toHaveProperty('ownWork');
  expect(f.calls[0].request.parameters).not.toHaveProperty('returnResult');
  await f.build().recover();
  expect(f.calls).toHaveLength(1);
});

it('replays the retained exact result after the agent settled but its acknowledgement was lost', async () => {
  const f = await fixture(); const waiting = f.start(); await f.wake;
  f.controls.afterExecution = async (operation) => {
    if (operation === 'main-create-settle') throw botBoundaryError('BOT_EXECUTION_FAILED', 503);
  };
  await expect(f.build().pull(f.bot.id)).rejects.toBeInstanceOf(AggregateError);
  expect(await waiting).toEqual(f.result);
  expect(await f.mains.inbox.pending(f.bot.id)).toEqual({ requests: [] });
  const retained = JSON.parse(await fs.readFile(f.file, 'utf8'));
  expect(retained).toMatchObject({ state: 'settled', acknowledged: false, reply: { ok: true, result: f.result } });
  const first = f.requests.find((request) => request.operation === 'main-create-settle').input;
  f.controls.afterExecution = null;

  await f.build().recover();

  expect(f.requests.filter((request) => request.operation === 'main-create-settle').map(({ input }) => input)).toEqual([first, first]);
  expect(f.calls).toHaveLength(1);
  expect(await f.inbox.request(f.caller, f.parameters)).toEqual(f.result);
});

it.each(['grant', 'registration', 'disabled'])('refuses a captured request after current %s authority is removed', async (kind) => {
  const f = await fixture(); const waiting = f.start(); await f.wake;
  if (kind === 'grant') delete f.bot.projects[f.target.id];
  if (kind === 'registration') f.projects.splice(1);
  if (kind === 'disabled') f.bot.enabled = false;

  if (kind === 'disabled') await expect(f.build().pull(f.bot.id)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  else {
    await f.build().pull(f.bot.id);
    await expect(waiting).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED', state: 'refused', status: 403 });
  }
  expect(f.calls).toEqual([]);
});

it('refuses a previously ready main request returned for another current mapping', async () => {
  const f = await fixture(); f.start(); await f.wake;
  const page = await f.mains.inbox.pending(f.bot.id);
  f.sessions.get(f.main.sessionId).time = { archived: 101 };
  const current = await f.mains.ensure(f.bot.id);
  f.controls.reply = (operation, input) => operation === 'main-create-pending'
    ? page : f.handlers[operation](input);

  await expect(f.build().pull(f.bot.id)).rejects.toMatchObject({ code: 'BOT_EXECUTION_UNRELATED_REPLY' });

  expect(current.sessionId).not.toBe(f.main.sessionId);
  expect(f.calls).toEqual([]);
  await expect(f.mains.withCurrent(page.requests[0].request.main, async () => { throw new Error('Stale mapping admitted'); }))
    .rejects.toMatchObject({ code: 'BOT_MAIN_CAPTURE_MISMATCH' });
});

it.each(['before', 'after'])('recovers a receipt write failure %s native creation without duplicating work', async (phase) => {
  const f = await fixture(); const waiting = f.start(); await f.wake;
  const rename = fs.rename; let commits = 0;
  const failureAt = phase === 'before' ? 1 : 2;
  const write = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to === f.file && ++commits === failureAt) throw Object.assign(new Error('Controlled disk full'), { code: 'ENOSPC' });
    return rename(from, to);
  });
  try { await expect(f.build().pull(f.bot.id)).rejects.toBeInstanceOf(AggregateError); }
  finally { write.mockRestore(); }
  expect(f.calls).toHaveLength(phase === 'before' ? 0 : 1);
  expect(await f.mains.inbox.pending(f.bot.id)).toMatchObject({ requests: [{ request: { ...f.caller, parameters: f.parameters } }] });

  await f.build().recover();

  if (phase === 'before') expect(await waiting).toEqual(f.result);
  else await expect(waiting).rejects.toMatchObject({ code: 'BOT_MAIN_CREATE_OUTCOME_UNKNOWN', state: 'outcome-unknown' });
  await f.build().recover();
  expect(f.calls).toHaveLength(1);
});

it('keeps a settled call immutable when a repeated page changes its exact parameters', async () => {
  const f = await fixture(); f.start(); await f.wake;
  const original = (await f.mains.inbox.pending(f.bot.id)).requests[0];
  f.controls.reply = (operation, input) => {
    if (operation === 'main-create-settle') throw botBoundaryError('BOT_EXECUTION_FAILED', 503);
    return f.handlers[operation](input);
  };
  await expect(f.build().pull(f.bot.id)).rejects.toBeInstanceOf(AggregateError);
  const saved = await fs.readFile(f.file, 'utf8');
  f.controls.reply = (operation, input) => operation === 'main-create-pending' ? {
    requests: [{ ...original, request: { ...original.request, parameters: { ...f.parameters, prompt: 'Changed' } } }],
  } : operation === 'main-create-settle' ? Promise.reject(botBoundaryError('BOT_EXECUTION_FAILED', 503)) : f.handlers[operation](input);

  await expect(f.build().pull(f.bot.id)).rejects.toMatchObject({
    errors: expect.arrayContaining([expect.objectContaining({ code: 'BOT_MAIN_CREATE_CHANGED' })]),
  });

  expect(await fs.readFile(f.file, 'utf8')).toBe(saved);
  expect(f.calls).toHaveLength(1);
});

it('retains uncertainty when shutdown interrupts native creation and never starts it again', async () => {
  const f = await fixture(); const waiting = f.start(); await f.wake;
  const entered = Promise.withResolvers(); const controller = new AbortController();
  f.creation.create = async (_admission, { signal }) => {
    entered.resolve();
    await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    return f.result;
  };
  const pulling = f.build().pull(f.bot.id, { signal: controller.signal });
  await entered.promise;
  controller.abort(new Error('Owner stopped'));
  await expect(pulling).rejects.toBeInstanceOf(AggregateError);

  await f.build().recover();

  await expect(waiting).rejects.toMatchObject({ code: 'BOT_MAIN_CREATE_OUTCOME_UNKNOWN', state: 'outcome-unknown' });
  expect(f.calls).toHaveLength(1);
});

it.each([{ sessionId: 'main' }, { projectId: 'unrelated' }, { metadata: {} }])('retains uncertainty for an invalid native result %j', async (change) => {
  const f = await fixture(); const waiting = f.start(); await f.wake;
  f.creation.create = async () => {
    const result = { ...f.result, ...change };
    if (change.sessionId) result.sessionId = f.main.sessionId;
    return result;
  };

  await f.build().pull(f.bot.id);

  await expect(waiting).rejects.toMatchObject({ code: 'BOT_MAIN_CREATE_OUTCOME_UNKNOWN', state: 'outcome-unknown' });
  await f.build().recover();
  expect(f.calls).toHaveLength(1);
});

it('retains a native placement refusal without a fallback and keeps unrelated calls progressing', async () => {
  const f = await fixture(); const first = f.start(); await f.wake;
  const secondCaller = { ...f.caller, callId: 'call_second' };
  const announced = Promise.withResolvers();
  const secondOwner = createBotExecutionOwner(f.deps);
  cleanups.push(async () => { await secondOwner.gateway.stop(); await secondOwner.artifacts.capture.flush(); });
  const secondInbox = createBotMainCreateInbox(secondOwner, { onPending: announced.resolve });
  const controller = new AbortController();
  const second = secondInbox.request(secondCaller, f.parameters, { signal: controller.signal });
  const handled = second.then(() => undefined, () => undefined);
  cleanups.push(async () => { controller.abort(new Error('Fixture stopped')); await handled; });
  await announced.promise;
  f.creation.create = async () => { throw new OpenChamberControlError('Placement is unavailable.', 501, { code: 'BOT_WORK_PLACEMENT_UNAVAILABLE' }); };
  f.controls.reply = (operation, input) => {
    if (operation === 'main-create-settle' && input.settlement.request.callId === f.caller.callId) {
      throw botBoundaryError('BOT_EXECUTION_FAILED', 503);
    }
    return f.handlers[operation](input);
  };

  await expect(f.build().pull(f.bot.id)).rejects.toBeInstanceOf(AggregateError);

  // Different inbox instances share disk; rereading a settled call needs no live waiter.
  await expect(secondInbox.request(secondCaller, f.parameters)).rejects.toMatchObject({ code: 'BOT_WORK_PLACEMENT_UNAVAILABLE' });
  expect(f.calls).toHaveLength(2);
  f.controls.reply = (operation, input) => f.handlers[operation](input);
  await f.build().recover();
  await expect(first).rejects.toMatchObject({ code: 'BOT_WORK_PLACEMENT_UNAVAILABLE', status: 501 });
  expect(f.calls).toHaveLength(2);
});

it.each(['drain', 'settlement', 'stalled', 'producer'])('recovers bounded pages with %s behavior', async (mode) => {
  let announced;
  const f = await fixture(() => announced?.resolve());
  let submitted = 0;
  const enqueue = async () => {
    announced = Promise.withResolvers();
    f.start(f.parameters, { ...f.caller, callId: `call_page${submitted++}` });
    await announced.promise;
  };
  for (let index = 0; index < 5; index++) await enqueue();
  let pages = 0; let stale = null; let blocked = mode === 'settlement';
  f.creation.create = async () => ({ ...f.result, sessionId: `ses_work${f.calls.length}` });
  f.controls.reply = async (operation, input) => {
    if (operation === 'main-create-settle' && blocked) { blocked = false; throw botBoundaryError('BOT_EXECUTION_FAILED', 503); }
    const result = await f.handlers[operation](input);
    if (operation !== 'main-create-pending') return result;
    if (++pages > 20) throw new Error('Producer recovery did not yield');
    const page = { requests: result.requests.slice(0, 2) };
    if (mode === 'stalled' && stale) return stale;
    stale = page; return page;
  };
  f.controls.afterExecution = async (operation) => { if (operation === 'main-create-settle' && mode === 'producer') await enqueue(); };
  if (mode === 'settlement' || mode === 'stalled') {
    const recovering = f.build().recover();
    await expect(recovering).rejects.toBeInstanceOf(AggregateError);
    if (mode === 'stalled') await expect(recovering).rejects.toMatchObject({ errors: [expect.objectContaining({ code: 'BOT_MAIN_CREATE_NO_PROGRESS' })] });
    expect(f.calls).toHaveLength(2);
    expect(pages).toBe(mode === 'settlement' ? 1 : 2);
  } else {
    const result = await f.build().recover();
    if (mode === 'drain') expect(f.calls).toHaveLength(submitted);
    expect(result).toEqual({ reschedule: mode === 'producer' });
    expect(pages).toBeGreaterThan(2);
  }
  f.controls.afterExecution = null; f.controls.reply = (operation, input) => f.handlers[operation](input);
  await expect(f.build().recover()).resolves.toEqual({ reschedule: false });
  expect(f.calls).toHaveLength(submitted);
  expect(new Set(f.calls.map(({ request }) => request.callId)).size).toBe(submitted);
  expect(await f.mains.inbox.pending(f.bot.id)).toEqual({ requests: [] });
});
