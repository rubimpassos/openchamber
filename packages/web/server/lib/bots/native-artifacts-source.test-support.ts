import type { SessionMessageAssistant, SessionMessageAssistantTool } from '@opencode/client';
import { BotArtifactError } from './artifacts-contract.js';
import { nativeArtifactBindingSchema } from './native-artifacts-contract.js';
import type { NativeArtifactBinding, NativeArtifactOrigin } from './native-artifacts-contract.js';
import { createNativeArtifactRenderReader } from './native-artifacts-source.js';
import type { JsonObject } from '../shared/json-values.js';

const defaultBinding = nativeArtifactBindingSchema.parse({
  kind: 'native-work', projectId: 'project', botId: 'bot', sessionId: 'ses_native',
  directory: '/spaces/abcdef123456/project', spaceId: 'abcdef123456', producingScope: 'a'.repeat(64),
  source: { kind: 'native-bot-checkout', projectDirectory: '/registered/project',
    projectId: 'project', botId: 'bot', sessionId: 'ses_native' },
});
const defaultOrigin = { sessionId: 'ses_native', messageId: 'msg_render', callId: 'call_render' };
export function nativeSourceFixture(binding: NativeArtifactBinding = defaultBinding, origin: NativeArtifactOrigin = defaultOrigin) {
  const initialTool = {
    type: 'tool', id: origin.callId, name: 'openchamber_render', time: { created: 100, ran: 101 },
    state: { status: 'running', input: { parameters: { html: ' \n<title>Calculator &amp; result</title><p>42</p>\n ', artifactFor: 'result' } }, metadata: {} },
  } satisfies SessionMessageAssistantTool;
  const message: SessionMessageAssistant = {
    id: origin.messageId, type: 'assistant', agent: 'build', model: { id: 'fixture', providerID: 'controlled' },
    time: { created: 90 }, content: [initialTool],
  };
  const state = { binding, message, allowed: true, status: 200 };
  const requests: { method: string; path: string; directory: string | null }[] = [];
  const read = createNativeArtifactRenderReader({ resolveSource: async () => {
    if (!state.allowed) throw new BotArtifactError('BOT_PROJECT_ACCESS_REQUIRED', 403);
    return {
      binding: state.binding,
      backend: {
        baseUrl: 'http://recorded-space.invalid',
        fetchImpl: async (url, init) => {
          const { body, ...options } = init ?? {};
          const request = new Request(url, body === undefined ? options : { ...options, body });
          request.signal.throwIfAborted();
          requests.push({ method: request.method, path: new URL(request.url).pathname, directory: request.headers.get('x-opencode-directory') });
          if (state.status !== 200) return Response.json({
            _tag: 'MessageNotFoundError', sessionID: origin.sessionId, messageID: origin.messageId, message: 'Message is unavailable',
          }, { status: state.status });
          return Response.json({ data: state.message });
        },
      },
    };
  } });
  const setTool = (tool: SessionMessageAssistantTool) => { state.message = { ...state.message, content: [tool] }; };
  const complete = (input: Extract<SessionMessageAssistantTool['state'], { status: 'running' }>['input'] = initialTool.state.input,
    data: JsonObject = { title: 'Calculator & result', shown: true }) => setTool({
    ...initialTool, time: { ...initialTool.time, completed: 200 },
    state: { status: 'completed', input, content: [{ type: 'text', text: JSON.stringify({ schemaVersion: 1, ok: true, action: 'render.page', data }) }] },
  });
  return { binding, origin, initialTool, state, requests, read, setTool, complete };
}
