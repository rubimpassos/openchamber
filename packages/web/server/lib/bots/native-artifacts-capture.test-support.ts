import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { z } from 'zod';
import { OpenCode } from '@opencode/client';
import type { SessionInfo, SessionMessageAssistant, SessionMessageAssistantTool } from '@opencode/client';
import { createAgentToolRuntime } from '../agent-tool/runtime.js';
import type { AgentToolDependencies, AgentToolInput } from '../agent-tool/runtime.js';
import { createPageControl } from '../openchamber-control/page-control.js';
import { withSourceControlFileLock } from '../source-control/file-lock.js';
import { BotArtifactError } from './artifacts-contract.js';
import { nativeArtifactBindingSchema } from './native-artifacts-contract.js';
import type { NativeArtifactManifest } from './native-artifacts-contract.js';
import { createNativeArtifactCapture } from './native-artifacts-capture.js';
import { createNativeArtifactRenderReader } from './native-artifacts-source.js';
import { createNativeArtifacts } from './native-artifacts.js';
import type { NativeArtifactAdmission, NativeArtifactCurrent } from './native-artifacts.js';
import { collectNativeArtifact, createNativeArtifactService, createNativeArtifactTransport } from './native-artifacts-transport.js';

export type RenderFormat = 'html' | 'ui';
type Options = { readonly plain?: boolean; readonly failWrite?: boolean; readonly failNotification?: boolean; readonly wrongExecution?: boolean };
type CaptureState = { current: NativeArtifactCurrent; sourceAvailable: boolean; message: SessionMessageAssistant };
export async function nativeCaptureFixture(format: RenderFormat = 'html', options: Options = {}) {
  const root = await fs.mkdtemp('/tmp/opencode/native-render-capture-');
  const directory = path.join(root, 'execution');
  const dataDir = path.join(root, 'execution-data');
  await fs.mkdir(directory);
  const image = path.join(directory, 'calculator.png');
  const imageBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=', 'base64');
  await fs.writeFile(image, imageBytes);
  const binding = nativeArtifactBindingSchema.parse({
    kind: 'native-work', projectId: 'project', botId: 'bot', sessionId: 'ses_native',
    directory, spaceId: 'abcdef123456', producingScope: 'a'.repeat(64),
    source: { kind: 'native-bot-checkout', projectDirectory: path.join(root, 'project'),
      projectId: 'project', botId: 'bot', sessionId: 'ses_native' },
  });
  const origin = { sessionId: 'ses_native', messageId: 'msg_render', callId: 'call_render' };
  const content = format === 'html' ? ` \n<title>Calculator result</title><p>42</p><img src="${image}">\n `
    : ` \nroot = Stack([Text("42"), Markdown("![Calculator](${image})")])\n `;
  const pageInput = { action: 'render.page', [format]: content, title: ' Calculator result ', awaitAnswer: true };
  const input: AgentToolInput = options.plain ? pageInput : { ...pageInput, artifactFor: 'result' };
  const wireInput = z.record(z.string(), z.json()).parse(input);
  const tool = { type: 'tool', id: origin.callId, name: 'openchamber_render', time: { created: 100, ran: 101 },
    state: { status: 'running', input: wireInput, metadata: {} } } satisfies SessionMessageAssistantTool;
  const current: NativeArtifactCurrent = { binding, bot: { id: 'bot', enabled: true,
    projects: { project: 'pr' }, artifacts: [{ id: 'result', label: 'Calculator result' }] } };
  const state: CaptureState = { current, sourceAvailable: true,
    message: { id: origin.messageId, type: 'assistant', agent: 'build',
      model: { id: 'fixture', providerID: 'controlled' }, time: { created: 90 }, content: [tool] } satisfies SessionMessageAssistant };
  const session: SessionInfo = { id: origin.sessionId, projectID: 'project', title: 'Calculator',
    cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 90, updated: 100 }, location: { directory } };
  const fetchImpl: typeof fetch = async (url, init) => {
    const { body, ...requestOptions } = init ?? {};
    const request = new Request(url, body === undefined ? requestOptions : { ...requestOptions, body });
    request.signal.throwIfAborted();
    const pathname = new URL(request.url).pathname;
    if (request.method !== 'GET') throw new Error('The wire fixture only accepts SDK reads');
    if (pathname === `/api/session/${origin.sessionId}`) return Response.json({ data: session });
    if (pathname === `/api/session/${origin.sessionId}/inbox`) return Response.json({ data: [] });
    if (pathname === `/api/session/${origin.sessionId}/message/${origin.messageId}` && state.sourceAvailable) return Response.json({ data: state.message });
    return Response.json({ _tag: 'MessageNotFoundError', message: 'Source unavailable' }, { status: 404 });
  };
  const baseUrl = 'http://recorded-space.invalid';
  const readVerifiedRender = createNativeArtifactRenderReader({ resolveSource: async (requested) => {
    if (JSON.stringify(requested) !== JSON.stringify({ sessionId: origin.sessionId, callId: origin.callId, messageId: origin.messageId })) {
      throw new BotArtifactError('BOT_ARTIFACT_BINDING_MISMATCH', 403);
    }
    if (!state.current.bot.enabled || !Object.hasOwn(state.current.bot.projects, binding.projectId)) throw new BotArtifactError('BOT_PROJECT_ACCESS_REQUIRED', 403);
    return { binding: state.current.binding, backend: { baseUrl, fetchImpl } };
  } });
  const admission: NativeArtifactAdmission = {
    readVerifiedRender,
    withCurrent: async (_sessionId, operation) => withSourceControlFileLock(path.join(root, 'private-work.lock'),
      () => operation(structuredClone(state.current))),
  };
  const captured: NativeArtifactManifest[] = [];
  const captureOptions: Parameters<typeof createNativeArtifactCapture>[0] = {
    dataDir, admission, execution: { directory, spaceId: options.wrongExecution ? 'fedcba654321' : binding.spaceId },
    onCaptured: async (manifest) => {
      if (options.failNotification) throw new Error('Capture notification unavailable');
      captured.push(manifest);
    },
  };
  const capture = createNativeArtifactCapture(options.failWrite
    ? { ...captureOptions, fsImpl: { ...fs, rename: async () => { throw new Error('Capture storage unavailable'); } } }
    : captureOptions);
  const ownerDataDir = path.join(root, 'owner-data');
  const owner = createNativeArtifacts({ dataDir: ownerDataDir, admission });
  const scope = { binding, origin };
  const service = createNativeArtifactService({ scope, capture, admission, assertAuthenticated: async () => {} });
  const transport = createNativeArtifactTransport({ request: service.request });
  const collect = () => collectNativeArtifact({ scope, transport, admission, artifacts: owner });
  const waiting = Promise.withResolvers<void>();
  const transitions: string[] = [];
  const pages = createPageControl({
    getClient: async () => OpenCode.make({ baseUrl, fetch: fetchImpl, headers: { 'x-opencode-directory': encodeURIComponent(directory) } }),
    isEnabled: async () => true, nativeArtifacts: capture,
    onPageWaitChange: (change) => { transitions.push(change.type); if (change.type === 'waiting') waiting.resolve(); },
  });
  const executeAction: NonNullable<AgentToolDependencies['executeAction']> = async (action, request, contextDirectory, context) => {
    if (action !== 'render.page') throw new Error('Only managed render is enabled in this fixture');
    return pages.render(request ?? {}, contextDirectory, { ...context, nativeBot: true });
  };
  const managed = createAgentToolRuntime({ crypto, fsPromises: fs, path, instanceDir: dataDir,
    getActivePort: () => null, executeAction, resolveSessionDirectory: async () => directory });
  const start = () => managed.execute({ tool: 'openchamber_render', input, sessionID: origin.sessionId,
    messageID: origin.messageId, callID: origin.callId, contextSessionId: 'unrelated' });
  const complete = (result: Awaited<ReturnType<typeof start>>) => {
    const envelope = z.object({ ok: z.boolean(), data: z.object({ answer: z.json().optional() }).optional() }).parse(result);
    const openchamber = { ok: envelope.ok };
    const metadata = { openchamber: envelope.data?.answer === undefined
      ? openchamber : { ...openchamber, answer: envelope.data.answer } };
    const completed: SessionMessageAssistantTool = { ...tool, time: { ...tool.time, completed: 200 },
      state: { status: 'completed', input: wireInput, metadata, content: [{ type: 'text', text: JSON.stringify(result) }] } };
    state.message = { ...state.message, content: [completed] };
  };
  return { root, dataDir, ownerDataDir, directory, image, imageBytes, binding, origin, content, input,
    state, admission, capture, captured, owner, pages, collect, waiting: waiting.promise, transitions, start, complete };
}
