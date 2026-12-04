import { expect, it } from 'vitest';
import { BOT_ARTIFACT_REPLY_BYTES } from '../agent-server/bot-artifact-service-contract.js';
import { captureNativeArtifact, nativeArtifactBindingSchema } from './native-artifacts-contract.js';
import { nativeSourceFixture } from './native-artifacts-source.test-support.js';

const sourceFormats = [
  ['html', ' \n<title>Calculator &amp; result</title><p>42</p>\n ', 'Calculator & result'],
  ['ui', ' \nroot = Text("42")\n ', 'Page'],
] as const;
it.each(sourceFormats)('reads an exact SDK %s tool input without trimming the retained body', async (...[format, content, title]: typeof sourceFormats[number]) => {
  const f = nativeSourceFixture();
  f.setTool({ ...f.initialTool, state: { status: 'running',
    input: { parameters: { [format]: content, title: '  ', artifactFor: 'result' } }, metadata: {} } });

  const render = await f.read(f.origin);

  expect(render).toEqual({ binding: f.binding, origin: f.origin, body: { format, content },
    kind: 'evidence', requirement: 'result', title, interaction: 'none', createdAt: 100 });
  expect(f.requests).toEqual([{ method: 'GET', path: '/api/session/ses_native/message/msg_render',
    directory: encodeURIComponent(f.binding.directory) }]);
});

it('uses explicit nested arguments before flattened and revived fields and normalizes managed boolean strings', async () => {
  const f = nativeSourceFixture();
  f.setTool({ ...f.initialTool, state: { status: 'running', metadata: {}, input: {
    action: JSON.stringify({ parameters: { title: 'Revived', artifactFor: 'result', html: '<p>Revived</p>' } }),
    html: '<p>Flattened</p>', title: 'Flattened', parameters: { html: ' <p>Nested</p> ', title: ' Nested ', awaitAnswer: 'true', answerLater: 'false' },
  } } });

  const render = await f.read(f.origin);

  expect(render).toMatchObject({ body: { format: 'html', content: ' <p>Nested</p> ' },
    title: 'Nested', requirement: 'result', interaction: 'awaitAnswer' });
});

it('keeps the captured identity stable when a running call completes with its actual result content', async () => {
  const f = nativeSourceFixture();
  const running = captureNativeArtifact(await f.read(f.origin));
  f.complete();

  const completed = captureNativeArtifact(await f.read(f.origin));

  expect(completed.manifest).toEqual(running.manifest);
  expect(completed.bytes).toEqual(running.bytes);
});

it('reads a completed live answer as render evidence without retaining or granting authority to the answer', async () => {
  const f = nativeSourceFixture();
  const input = { html: '<p>42</p>', title: 'Result', artifactFor: 'result', awaitAnswer: true };
  f.complete(input, { title: 'Result', answer: { answered: true, summary: 'Accepted', data: { approved: true } } });

  const render = await f.read(f.origin);

  expect(render.interaction).toBe('awaitAnswer');
  expect(render).not.toHaveProperty('answer');
});

it('requires actual completed result content even when tool metadata claims success', async () => {
  const f = nativeSourceFixture();
  f.setTool({ ...f.initialTool, state: { status: 'completed', input: f.initialTool.state.input,
    metadata: { openchamber: { ok: true } }, content: [{ type: 'text', text: JSON.stringify({ ok: false, action: 'render.page' }) }] } });

  await expect(f.read(f.origin)).rejects.toMatchObject({ code: 'BOT_NATIVE_ARTIFACT_RESULT_REQUIRED' });
});

const resultFields = ['title', 'reference'] as const;
it.each(resultFields)('refuses a completed result linked to a different %s', async (condition: typeof resultFields[number]) => {
  const f = nativeSourceFixture();
  const render = await f.read(f.origin);
  const snapshot = captureNativeArtifact(render);
  f.complete(f.initialTool.state.input, condition === 'title'
    ? { title: 'Another page', shown: true }
    : { title: render.title, shown: true, artifact: { ...snapshot.manifest.metadata,
      source: { ...f.origin, callId: 'call_other' }, publication: 'captured' } });

  await expect(f.read(f.origin)).rejects.toMatchObject({ code: 'BOT_NATIVE_ARTIFACT_RESULT_MISMATCH' });
});

const sourceFields = ['message', 'call', 'tool', 'duplicate'] as const;
it.each(sourceFields)('refuses a missing or mismatched %s source without scanning history', async (condition: typeof sourceFields[number]) => {
  const f = nativeSourceFixture();
  switch (condition) {
    case 'message': f.state.message = { ...f.state.message, id: 'msg_other' }; break;
    case 'call': f.setTool({ ...f.initialTool, id: 'call_other' }); break;
    case 'tool': f.setTool({ ...f.initialTool, name: 'ordinary_tool' }); break;
    case 'duplicate': f.state.message = { ...f.state.message, content: [f.initialTool, f.initialTool] }; break;
    default: condition satisfies never;
  }

  await expect(f.read(f.origin)).rejects.toMatchObject({ code: 'BOT_NATIVE_ARTIFACT_SOURCE_REQUIRED' });
  expect(f.requests).toHaveLength(1);
});

const incompleteStates = ['streaming', 'error'] as const;
it.each(incompleteStates)('keeps %s input distinct from a finalized running render', async (status: typeof incompleteStates[number]) => {
  const f = nativeSourceFixture();
  switch (status) {
    case 'streaming': f.setTool({ ...f.initialTool, state: { status, input: '{"parameters":' } }); break;
    case 'error': f.setTool({ ...f.initialTool, state: { status, input: f.initialTool.state.input,
      error: { type: 'aborted', message: 'Stopped' }, metadata: { openchamber: { ok: true } } } }); break;
    default: status satisfies never;
  }

  await expect(f.read(f.origin)).rejects.toMatchObject({
    code: status === 'streaming' ? 'BOT_NATIVE_ARTIFACT_SOURCE_INCOMPLETE' : 'BOT_NATIVE_ARTIFACT_SOURCE_FAILED',
  });
});

const admissionChecks = ['grant', 'root'] as const;
it.each(admissionChecks)('checks private %s admission before any SDK source request', async (condition: typeof admissionChecks[number]) => {
  const f = nativeSourceFixture();
  switch (condition) {
    case 'grant': f.state.allowed = false; break;
    case 'root': f.state.binding = nativeArtifactBindingSchema.parse({ ...f.binding, sessionId: 'ses_other',
      source: { ...f.binding.source, sessionId: 'ses_other' } }); break;
    default: condition satisfies never;
  }

  await expect(f.read(f.origin)).rejects.toMatchObject({
    code: condition === 'grant' ? 'BOT_PROJECT_ACCESS_REQUIRED' : 'BOT_ARTIFACT_BINDING_MISMATCH',
  });
  expect(f.requests).toEqual([]);
});

it('propagates an unavailable exact message rather than presenting empty evidence', async () => {
  const f = nativeSourceFixture();
  f.state.status = 404;

  await expect(f.read(f.origin)).rejects.toThrow();
  expect(f.requests).toHaveLength(1);
});

it('refuses a redirected source response without treating it as a different message backend', async () => {
  const f = nativeSourceFixture();
  f.state.status = 302;

  await expect(f.read(f.origin)).rejects.toMatchObject({
    reason: 'Transport', cause: { code: 'BOT_NATIVE_ARTIFACT_SOURCE_RESPONSE_INVALID' },
  });
});

it('bounds the raw SDK message response before JSON decoding', async () => {
  const f = nativeSourceFixture();
  f.state.message = { ...f.state.message, content: [{ type: 'text', text: 'x'.repeat(BOT_ARTIFACT_REPLY_BYTES + 1) }] };

  await expect(f.read(f.origin)).rejects.toMatchObject({
    reason: 'Transport', cause: { code: 'BOT_NATIVE_ARTIFACT_SOURCE_TOO_LARGE' },
  });
});
