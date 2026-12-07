import { expect, it } from 'vitest';
import { createAgentBotMainResultReceiver } from './bot-service-main.js';
import { BOT_SERVICE_ROUTE } from './bot-service-contract.js';
import { buildDispatchResultMessage } from '../dispatch-results/runtime.js';
import { fixture } from './bot-service-main.test-support.js';
import { describeBotPurpose } from '../session-knowledge/runtime.js';

const sourceSessionId = 'ses_authorizedwork';
const message = () => ({
  ...buildDispatchResultMessage({ sessionId: sourceSessionId, title: 'Work',
    outcome: { state: 'completed', text: 'The answer.', errorMessage: '' } }),
  id: 'msg_immutable12345', delivery: 'steer', resume: true,
});
const receiverFor = (f, overrides = {}) => createAgentBotMainResultReceiver(f.upstream, {
  capture: f.request,
  readCapture: async () => f.controls.capture,
  resolveProject: async (id) => id === f.project.id ? f.project : null,
  readBot: async (id) => id === f.bot.id ? f.bot : null,
  hasSourceWork: async ({ main, sourceSessionId: source }) => source === sourceSessionId
    && JSON.stringify(main) === JSON.stringify(f.request),
  ...overrides,
});

it('delivers the bounded dispatch answer into the exact ready main receipt without changing its ID', async () => {
  const f = await fixture(); const session = await f.main.ensure(f.bot.id);
  const receiver = receiverFor(f); const input = message();
  expect(await receiver.isSessionArchived(session.sessionId)).toBe(false);
  expect(await receiver.sendSynthetic(session.sessionId, input)).toEqual({ sessionId: session.sessionId, messageId: input.id });
  expect([...f.synthetic.values()]).toEqual([input]);
  expect(f.syntheticAttempts[0].sessionId).toBe(session.sessionId);
  expect(f.clientDirectories.at(-1)).toBe(session.directory);
});

it('refreshes current purpose before a result wakes its captured main', async () => {
  const f = await fixture(); const session = await f.main.ensure(f.bot.id);
  f.bot.name = 'Catalog guide';
  f.bot.mission = 'Explain the controlled catalog labels.';
  await receiverFor(f).sendSynthetic(session.sessionId, message());

  expect(f.syntheticPurposes).toEqual([describeBotPurpose(f.bot)]);
  expect([...f.synthetic.values()]).toEqual([message()]);
});
it('acknowledges the same immutable ID after a lost native delivery response', async () => {
  const f = await fixture(); const session = await f.main.ensure(f.bot.id);
  const receiver = receiverFor(f); f.controls.dropSynthetic = true;
  await expect(receiver.sendSynthetic(session.sessionId, message())).rejects.toMatchObject({ status: 503 });
  f.controls.dropSynthetic = false;
  await expect(receiver.sendSynthetic(session.sessionId, message())).resolves.toMatchObject({ messageId: message().id });
  expect([...f.synthetic.values()]).toEqual([message()]);
  expect(f.syntheticAttempts.map(({ message: value }) => value.id)).toEqual([message().id, message().id]);
});

it.each(['native archive', 'owner archive', 'explicit no resume'])('records without resuming for %s', async (condition) => {
  const f = await fixture({ configureExecution: () => ({
    isSessionArchived: async () => condition === 'owner archive',
  }) });
  const session = await f.main.ensure(f.bot.id);
  if (condition === 'native archive') f.sessions.get(session.sessionId).time = { archived: 17 };
  const receiver = receiverFor(f);
  expect(await receiver.isSessionArchived(session.sessionId)).toBe(condition !== 'explicit no resume');
  await receiver.sendSynthetic(session.sessionId, { ...message(), resume: condition !== 'explicit no resume' });
  expect([...f.synthetic.values()]).toEqual([{ ...message(), resume: false }]);
});

it('rechecks archival at delivery after an earlier active receiver lookup', async () => {
  const f = await fixture(); const session = await f.main.ensure(f.bot.id);
  const receiver = receiverFor(f);
  expect(await receiver.isSessionArchived(session.sessionId)).toBe(false);
  f.sessions.get(session.sessionId).time = { archived: 19 };
  await receiver.sendSynthetic(session.sessionId, message());
  expect([...f.synthetic.values()]).toEqual([{ ...message(), resume: false }]);
});

it.each(['mapping', 'grant', 'disabled bot', 'source', 'target', 'revoked during association'])(
  'rejects %s before any native write without treating an owner conflict as acknowledgement', async (condition) => {
    const f = await fixture(); const session = await f.main.ensure(f.bot.id);
    const receiver = receiverFor(f, condition === 'revoked during association' ? {
      hasSourceWork: async () => { f.bot.projects = {}; return true; },
    } : {});
    if (condition === 'mapping') f.controls.capture = { ...f.request,
      capture: { ...f.request.capture, session: { ...f.request.capture.session, createdAt: 19 } } };
    if (condition === 'grant') f.bot.projects = {};
    if (condition === 'disabled bot') f.bot.enabled = false;
    const input = message();
    if (condition === 'source') input.metadata.sessionID = 'ses_otherwork';
    await expect(receiver.sendSynthetic(condition === 'target' ? 'ses_othermain' : session.sessionId, input))
      .rejects.toMatchObject({ code: 'BOT_MAIN_RESULT_DELIVERY_FAILED', status: 503 });
    expect(f.syntheticAttempts).toEqual([]);
    expect(f.requests.filter(({ operation }) => operation === 'main-result-deliver')).toEqual([]);
  },
);

it.each(['receipt', 'native identity', 'missing', 'unregistered', 'archive read failure'])(
  'keeps delivery failed for %s instead of acknowledging a conflict or missing receiver', async (condition) => {
    let archiveReadFails = false;
    const f = await fixture({ configureExecution: () => ({
      isSessionArchived: async () => {
        if (archiveReadFails) throw new Error('Archive unavailable');
        return false;
      },
    }) });
    const session = await f.main.ensure(f.bot.id);
    archiveReadFails = condition === 'archive read failure';
    if (condition === 'receipt') f.request.capture.session.createdAt += 1;
    if (condition === 'native identity') f.sessions.get(session.sessionId).metadata.openchamber.automation.botId = 'other';
    if (condition === 'missing') f.sessions.delete(session.sessionId);
    if (condition === 'unregistered') f.controls.registered = false;
    await expect(receiverFor(f).sendSynthetic(session.sessionId, message())).rejects.toMatchObject({ status: 503 });
    expect(f.syntheticAttempts).toEqual([]);
  },
);

it.each([404, 409, 500])('does not acknowledge an undeclared native delivery failure %s', async (status) => {
  const f = await fixture(); const session = await f.main.ensure(f.bot.id);
  f.controls.syntheticStatus = status;
  await expect(receiverFor(f).sendSynthetic(session.sessionId, message())).rejects.toMatchObject({ status: 503 });
  expect(f.synthetic.size).toBe(0);
});

it.each(['source', 'delivery', 'id', 'size', 'path'])('refuses malformed dispatch %s at the private codec', async (field) => {
  const f = await fixture(); await f.main.ensure(f.bot.id);
  const input = message();
  if (field === 'source') input.metadata.source = 'openchamber-notice';
  if (field === 'delivery') input.delivery = 'prompt';
  if (field === 'id') input.id = 'chosen';
  if (field === 'size') input.text = 'x'.repeat(200_001);
  if (field === 'path') input.directory = f.project.path;
  expect(await f.send('main-result-deliver', { ...f.request, message: input })).toMatchObject({ status: 400 });
  expect(f.syntheticAttempts).toEqual([]);
});

it('requires agent authentication for result delivery', async () => {
  const f = await fixture();
  const response = await fetch(`${f.server.origin}${BOT_SERVICE_ROUTE}/main-result-deliver`, {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ ...f.request, message: message() }),
  });
  expect(response.status).toBe(401);
  expect(f.syntheticAttempts).toEqual([]);
});

it.each(['messageId', 'sessionId'])('rejects an unrelated %s in a correctly associated reply', async (field) => {
  const f = await fixture(); const session = await f.main.ensure(f.bot.id);
  f.controls.reply = async (operation, input) => operation === 'main-result-deliver'
    ? { sessionId: session.sessionId, messageId: message().id, [field]: field === 'messageId' ? 'msg_unrelated123' : 'ses_unrelated' }
    : f.execution.execute(operation, input);
  await expect(receiverFor(f).sendSynthetic(session.sessionId, message())).rejects.toMatchObject({
    status: 503, cause: { code: 'BOT_EXECUTION_UNRELATED_REPLY' },
  });
});
