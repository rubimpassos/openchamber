import path from 'node:path';
import { expect, it } from 'vitest';
import { fixture as executionFixture, cleanups } from '../agent-server/bot-service-main.test-support.js';
import { createBotExecutionOwner } from './agent-execution-owner.js';
import { createBotMainExecutionHandlers } from './agent-execution-main.js';
import { createBotMainCreateInbox } from './main-create-inbox.js';
import { createOwnerBotMainSessions } from './owner-main-sessions.js';
import { BOT_SERVICE_ROUTE, botBoundaryError } from '../agent-server/bot-service-contract.js';

const fixture = async (onPending = () => {}) => {
  const f = await executionFixture();
  const options = { dataDir: path.join(f.root, 'owner'), upstream: f.upstream,
    readBot: async (id) => id === f.bot.id ? f.bot : null,
    listProjects: async () => [f.project], select: async () => f.request.capture.selection, now: () => 100,
  };
  const owner = createOwnerBotMainSessions(options);
  const main = await owner.ensure(f.bot.id);
  let inbox; const wake = Promise.withResolvers(); let wakeFails = false;
  const rebuild = () => {
    const executionOwner = createBotExecutionOwner(f.deps);
    cleanups.push(async () => { await executionOwner.gateway.stop(); await executionOwner.artifacts.capture.flush(); });
    inbox = createBotMainCreateInbox(executionOwner, { onPending: (event) => {
      wake.resolve(event);
      onPending(event);
      if (wakeFails) throw new Error('Controlled wake failure');
    } });
    const handlers = createBotMainExecutionHandlers(executionOwner, inbox);
    f.controls.reply = (operation, input) => handlers[operation](input);
    return inbox;
  };
  rebuild();
  const caller = { sessionId: main.sessionId, callId: 'call_create' };
  const parameters = { action: 'session.create', projectId: f.project.id, prompt: 'Read the selected project.',
    title: 'Work', model: 'test/model', agent: 'build', variant: 'small', returnResult: true, ownWork: false };
  const result = { sessionId: 'ses_work', directory: f.project.path, projectId: f.project.id,
    model: { providerID: 'test', modelID: 'model' }, promptDispatched: true, dispatchedAsCommand: false,
    resultDelivery: { status: 'pending', note: 'The result will return to the main chat.' } };
  const start = (input = parameters, identity = caller) => {
    const controller = new AbortController();
    const running = inbox.request(identity, input, { signal: controller.signal });
    const handled = running.then(() => undefined, () => undefined);
    cleanups.push(async () => { controller.abort(new Error('Fixture closed')); await handled; });
    return { running, controller };
  };
  return { ...f, owner, main, caller, parameters, result, start, rebuild,
    reopen: () => createOwnerBotMainSessions(options),
    request: (caller, parameters, options) => inbox.request(caller, parameters, options),
    announced: () => wake.promise,
    failWake: () => { wakeFails = true; } };
};

it('round-trips a scoped create over authenticated pull/settle without creating work or a legacy item', async () => {
  const f = await fixture(); const { running } = f.start(); const hint = await f.announced();
  const page = await f.owner.inbox.pending(f.bot.id);
  const entry = page.requests[0];
  expect(hint).toEqual({ sessionId: f.main.sessionId, requestId: entry.id });
  expect(entry.request.parameters).toEqual(f.parameters);
  expect(entry.request.sessionId).toBe(f.main.sessionId);
  expect(entry.request.callId).toBe(f.caller.callId);
  expect((await fetch(`${f.server.origin}${BOT_SERVICE_ROUTE}/main-create-pending`, {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(entry.request.main),
  })).status).toBe(401);

  expect(await f.owner.inbox.settle(f.bot.id, { ...entry, reply: { ok: true, result: f.result } })).toEqual({ settled: true });
  expect(await running).toEqual(f.result);
  expect(await f.owner.inbox.pending(f.bot.id)).toEqual({ requests: [] });
  expect(f.created.map((session) => session.id)).toEqual([f.main.sessionId]);
});

it('persists exact pending input across waiter cancellation and reconstructs immutable success after restart', async () => {
  const f = await fixture(); const { running, controller } = f.start(); await f.announced();
  const entry = (await f.owner.inbox.pending(f.bot.id)).requests[0];
  controller.abort(new Error('Stopped locally'));
  await expect(running).rejects.toThrow('Stopped locally');
  f.rebuild();
  expect(await f.reopen().inbox.pending(f.bot.id)).toEqual({ requests: [entry] });
  const settlement = { ...entry, reply: { ok: true, result: f.result } };
  await f.reopen().inbox.settle(f.bot.id, settlement);
  f.rebuild();
  expect(await f.request(f.caller, f.parameters)).toEqual(f.result);
  expect(await f.reopen().inbox.settle(f.bot.id, settlement)).toEqual({ settled: true });
  await expect(f.reopen().inbox.settle(f.bot.id, { ...settlement,
    reply: { ok: true, result: { ...f.result, sessionId: 'ses_changed' } } })).rejects.toMatchObject({ code: 'BOT_ISOLATED_TOOL_CHANGED' });
  expect(f.created).toHaveLength(1);
});

it('retains a failed wake and replays the owner refusal after reconstruction', async () => {
  const f = await fixture(); f.failWake();
  await expect(f.request(f.caller, f.parameters)).rejects.toThrow('Controlled wake failure');
  f.rebuild();
  const entry = (await f.reopen().inbox.pending(f.bot.id)).requests[0];
  await f.reopen().inbox.settle(f.bot.id, { ...entry, reply: { ok: false,
    error: { code: 'BOT_WORK_PLACEMENT_UNAVAILABLE', status: 503, state: 'needs-you' } } });
  f.rebuild();
  await expect(f.request(f.caller, f.parameters)).rejects.toMatchObject({
    code: 'BOT_WORK_PLACEMENT_UNAVAILABLE', status: 503, state: 'needs-you',
  });
  expect(f.created).toHaveLength(1);
});

it('recovers a lost settlement acknowledgement with the same durable result after restart', async () => {
  const f = await fixture(); const { running } = f.start(); await f.announced();
  const entry = (await f.owner.inbox.pending(f.bot.id)).requests[0];
  const settlement = { ...entry, reply: { ok: true, result: f.result } };
  f.controls.afterExecution = async (operation) => {
    if (operation === 'main-create-settle') throw botBoundaryError('BOT_EXECUTION_FAILED', 503);
  };
  await expect(f.owner.inbox.settle(f.bot.id, settlement)).rejects.toMatchObject({ code: 'BOT_EXECUTION_FAILED' });
  expect(await running).toEqual(f.result);
  f.controls.afterExecution = null; f.rebuild();
  expect(await f.reopen().inbox.settle(f.bot.id, settlement)).toEqual({ settled: true });
  expect(await f.request(f.caller, f.parameters)).toEqual(f.result);
  expect(f.created).toHaveLength(1);
});

it.each([
  { encoding: 'ASCII', character: 'x', count: 42, pageSize: 41 },
  { encoding: 'UTF8', character: '\u4e2d', count: 14, pageSize: 13 },
])('pages whole $encoding requests within the authenticated byte cap', async ({ character, count, pageSize }) => {
  const allPending = Promise.withResolvers(); let announced = 0;
  const f = await fixture(() => { if (++announced === count) allPending.resolve(); });
  for (let index = 0; index < count; index++) {
    f.start({ ...f.parameters, prompt: character.repeat(100_000) }, { ...f.caller, callId: `call_page_${index}` });
  }
  await allPending.promise;
  const first = await f.owner.inbox.pending(f.bot.id);
  expect(first.requests).toHaveLength(pageSize);
  expect(first.requests.every(({ request }) => request.parameters.prompt === character.repeat(100_000))).toBe(true);
  await f.owner.inbox.settle(f.bot.id, { ...first.requests[0], reply: { ok: true, result: f.result } });
  const next = await f.owner.inbox.pending(f.bot.id);
  expect(next.requests).toHaveLength(count - 1);
  expect(next.requests.some(({ id }) => id === first.requests[0].id)).toBe(false);
  expect(new Set([...first.requests, ...next.requests].map(({ id }) => id)).size).toBe(count);
  expect(f.created).toHaveLength(1);
});

it('refuses changed call parameters and settlement association while preserving the original pending call', async () => {
  const f = await fixture(); const { running } = f.start(); await f.announced();
  const entry = (await f.owner.inbox.pending(f.bot.id)).requests[0];
  await expect(f.request(f.caller, { ...f.parameters, prompt: 'Changed' })).rejects.toMatchObject({ code: 'BOT_ISOLATED_TOOL_CHANGED' });
  const changed = { ...entry, request: { ...entry.request, parameters: { ...f.parameters, title: 'Changed' } },
    reply: { ok: true, result: f.result } };
  await expect(f.owner.inbox.settle(f.bot.id, changed)).rejects.toMatchObject({ code: 'BOT_ISOLATED_TOOL_CHANGED' });
  expect(await f.owner.inbox.pending(f.bot.id)).toEqual({ requests: [entry] });
  await f.owner.inbox.settle(f.bot.id, { ...entry, reply: { ok: true, result: f.result } });
  expect(await running).toEqual(f.result);
});

it.each(['sessionId', 'callId', 'callerSessionId', 'directory', 'metadata', 'permissions', 'url'])(
  'refuses submitted %s in the create parameters', async (field) => {
    const f = await fixture(); f.failWake();
    await expect(f.request(f.caller, { ...f.parameters, [field]: 'submitted' })).rejects.toThrow();
    expect(await f.owner.inbox.pending(f.bot.id)).toEqual({ requests: [] });
    expect(f.created).toHaveLength(1);
  });

it.each([{ action: 'session.send' }, { ownWork: true }, { returnResult: false }, { projectId: 'absent' }, { prompt: 'x'.repeat(100_001) }])(
  'refuses an unsupported main create scope %# without effects', async (change) => {
    const f = await fixture(); f.failWake();
    await expect(f.request(f.caller, { ...f.parameters, ...change })).rejects.toThrow();
    expect(await f.owner.inbox.pending(f.bot.id)).toEqual({ requests: [] });
    expect(f.created).toHaveLength(1);
  });

it('requires a ready execution receipt for the local caller even if another main is ready', async () => {
  const f = await fixture(); f.failWake();
  await expect(f.request({ ...f.caller, sessionId: 'ses_other' }, f.parameters)).rejects.toMatchObject({ code: 'BOT_MAIN_CAPTURE_MISMATCH' });
  expect(await f.owner.inbox.pending(f.bot.id)).toEqual({ requests: [] });
});

it.each(['directory', 'lead', 'bot', 'archived'])('refuses a local caller whose canonical %s no longer matches', async (field) => {
  const f = await fixture(); f.failWake(); const info = f.sessions.get(f.main.sessionId);
  if (field === 'directory') info.location.directory = f.project.path;
  if (field === 'lead') info.metadata.openchamber.lead.at++;
  if (field === 'bot') info.metadata.openchamber.automation.botId = 'another';
  if (field === 'archived') info.time = { archived: 101 };
  await expect(f.request(f.caller, f.parameters)).rejects.toMatchObject({
    code: field === 'archived' ? 'BOT_MAIN_SESSION_ARCHIVED' : 'BOT_MAIN_SESSION_MISMATCH',
  });
  expect(f.created).toHaveLength(1);
});

it('denies pull and settlement after the private mapping loses access, without discarding pending input', async () => {
  const f = await fixture(); const { running } = f.start(); await f.announced();
  const entry = (await f.owner.inbox.pending(f.bot.id)).requests[0];
  f.bot.projects = {};
  await expect(f.owner.inbox.pending(f.bot.id)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  await expect(f.owner.inbox.settle(f.bot.id, { ...entry, reply: { ok: true, result: f.result } }))
    .rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  f.bot.projects = { [f.project.id]: 'read' };
  expect(await f.owner.inbox.pending(f.bot.id)).toEqual({ requests: [entry] });
  await f.owner.inbox.settle(f.bot.id, { ...entry, reply: { ok: true, result: f.result } });
  expect(await running).toEqual(f.result);
});

it('refuses the old capture after the front door authorizes an archived-main replacement', async () => {
  const f = await fixture(); const { running, controller } = f.start(); await f.announced();
  const entry = (await f.owner.inbox.pending(f.bot.id)).requests[0];
  controller.abort(new Error('Main archived')); await expect(running).rejects.toThrow('Main archived');
  f.sessions.get(f.main.sessionId).time = { archived: 101 };
  const current = await f.owner.ensure(f.bot.id);
  const realPeer = f.controls.reply;
  f.controls.reply = async (operation) => operation === 'main-read' ? { session: current, archived: false } : { settled: true };
  await expect(f.owner.inbox.settle(f.bot.id, { ...entry, reply: { ok: true, result: f.result } }))
    .rejects.toMatchObject({ code: 'BOT_MAIN_CAPTURE_MISMATCH' });
  f.controls.reply = realPeer;
  expect(await f.owner.inbox.pending(f.bot.id)).toEqual({ requests: [] });
});

it('refuses an unrelated pending capture even when the private response envelope matches', async () => {
  const f = await fixture(); f.start(); await f.announced();
  const entry = (await f.owner.inbox.pending(f.bot.id)).requests[0];
  f.controls.reply = async (operation) => operation === 'main-read' ? { session: f.main, archived: false } : {
    requests: [{ ...entry, request: { ...entry.request, main: { ...entry.request.main,
      capture: { ...entry.request.main.capture, botId: 'another' } } } }],
  };
  await expect(f.owner.inbox.pending(f.bot.id)).rejects.toMatchObject({ code: 'BOT_EXECUTION_UNRELATED_REPLY' });
});

it.each(['metadata', 'permissions'])('refuses a generic %s field in a create result without settling', async (field) => {
  const f = await fixture(); const { running } = f.start(); await f.announced();
  const entry = (await f.owner.inbox.pending(f.bot.id)).requests[0];
  await expect(f.owner.inbox.settle(f.bot.id, { ...entry, reply: {
    ok: true, result: { ...f.result, [field]: {} },
  } })).rejects.toThrow();
  expect(await f.owner.inbox.pending(f.bot.id)).toEqual({ requests: [entry] });
  await f.owner.inbox.settle(f.bot.id, { ...entry, reply: { ok: true, result: f.result } });
  expect(await running).toEqual(f.result);
});

it('keeps standalone main handlers unavailable without an injected inbox', async () => {
  const f = await executionFixture(); await f.main.ensure(f.bot.id);
  const handlers = createBotMainExecutionHandlers(createBotExecutionOwner(f.deps));
  f.controls.reply = (operation, input) => handlers[operation](input);
  expect(await f.send('main-create-pending')).toMatchObject({ status: 503, body: { code: 'BOT_MAIN_CREATE_INBOX_UNAVAILABLE' } });
  expect(f.created).toHaveLength(1);
});
