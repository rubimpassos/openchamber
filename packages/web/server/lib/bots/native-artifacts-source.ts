import { z } from 'zod';
import type { SessionMessageAssistantTool } from '@opencode/client';
import { createOpenCodeClient } from '../openchamber-sessions/opencode-client.js';
import type { OpenCodeClientOptions } from '../openchamber-sessions/opencode-client.js';
import { readBoundedResponseText } from '../guests/response-body.js';
import { normalizeRenderPageInput } from '../openchamber-control/render-page-input.js';
import { readToolEnvelope } from '../openchamber-control/tool-envelope.js';
import { isString } from '../shared/guards.js';
import { BOT_ARTIFACT_REPLY_BYTES } from '../agent-server/bot-artifact-service-contract.js';
import { artifactIdFor, BotArtifactError } from './artifacts-contract.js';
import { nativeArtifactBindingSchema, nativeArtifactMetadataSchema, nativeArtifactOriginSchema, nativeArtifactRenderSchema } from './native-artifacts-contract.js';
import type { NativeArtifactBinding, NativeArtifactOrigin, NativeArtifactRender } from './native-artifacts-contract.js';
import type { NativeArtifactAdmission } from './native-artifacts.js';

export type NativeArtifactSource = {
  readonly binding: NativeArtifactBinding;
  readonly backend: {
    readonly baseUrl: string;
    readonly fetchImpl: NonNullable<OpenCodeClientOptions['fetchImpl']>;
  };
};
type Options = {
  readonly resolveSource: (origin: NativeArtifactOrigin) => Promise<NativeArtifactSource>;
};
const object = z.record(z.string(), z.unknown());
const resultSchema = z.object({
  title: z.string().optional(), shown: z.boolean().optional(),
  answer: z.object({ answered: z.boolean() }).optional(),
  artifact: nativeArtifactMetadataSchema.extend({ publication: z.enum(['captured', 'attached']) }).optional(),
});

function recordedArguments(input: Extract<SessionMessageAssistantTool['state'], { status: 'running' }>['input']) {
  const raw = object.parse(input);
  const args = { ...raw, ...object.safeParse(raw.parameters).data };
  args.action = raw.action;
  if (isString(args.action) && args.action.trim().startsWith('{')) {
    let revived: Record<string, unknown> = {};
    try { revived = object.safeParse(JSON.parse(args.action)).data ?? {}; }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    for (const [field, value] of Object.entries({ ...revived, ...object.safeParse(revived.parameters).data })) {
      if (!Object.hasOwn(args, field)) args[field] = value;
    }
  }
  for (const field of ['awaitAnswer', 'answerLater'] as const) {
    if (args[field] === 'true') args[field] = true;
    else if (args[field] === 'false') args[field] = false;
  }
  return args;
}

function assertCompletedResult(state: Extract<SessionMessageAssistantTool['state'], { status: 'completed' }>, render: NativeArtifactRender) {
  const envelope = readToolEnvelope(state.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n'));
  if (!envelope?.ok || envelope.action !== 'render.page') throw new BotArtifactError('BOT_NATIVE_ARTIFACT_RESULT_REQUIRED', 409);
  const result = resultSchema.parse(envelope.data);
  if (result.title !== undefined && result.title !== render.title) throw new BotArtifactError('BOT_NATIVE_ARTIFACT_RESULT_MISMATCH', 409);
  switch (render.interaction) {
    case 'none':
      if (result.shown !== true) throw new BotArtifactError('BOT_NATIVE_ARTIFACT_RESULT_MISMATCH', 409);
      break;
    case 'awaitAnswer':
      if (!result.answer) throw new BotArtifactError('BOT_NATIVE_ARTIFACT_RESULT_MISMATCH', 409);
      break;
    default: return assertNever(render.interaction);
  }
  const reference = result.artifact;
  if (reference && (reference.id !== artifactIdFor(render.origin) || JSON.stringify(reference.source) !== JSON.stringify(render.origin)
    || reference.kind !== render.kind || reference.requirement !== render.requirement || reference.title !== render.title
    || reference.createdAt !== render.createdAt || reference.interaction !== render.interaction)) {
    throw new BotArtifactError('BOT_NATIVE_ARTIFACT_RESULT_MISMATCH', 409);
  }
}

export function createNativeArtifactRenderReader({ resolveSource }: Options): NativeArtifactAdmission['readVerifiedRender'] {
  return async (input) => {
    const origin = nativeArtifactOriginSchema.parse(input);
    const source = await resolveSource(origin);
    const binding = nativeArtifactBindingSchema.parse(source.binding);
    if (binding.sessionId !== origin.sessionId) throw new BotArtifactError('BOT_ARTIFACT_BINDING_MISMATCH', 403);
    const signal = AbortSignal.timeout(15_000);
    const client = createOpenCodeClient({
      baseUrl: source.backend.baseUrl, directory: binding.directory,
      fetchImpl: async (url, init) => {
        const response = await source.backend.fetchImpl(url, { ...init, redirect: 'error' });
        if (response.redirected || response.status >= 300 && response.status < 400) {
          await response.body?.cancel();
          throw new BotArtifactError('BOT_NATIVE_ARTIFACT_SOURCE_RESPONSE_INVALID', 502);
        }
        const body = await readBoundedResponseText(response, BOT_ARTIFACT_REPLY_BYTES);
        switch (body.tooLarge) {
          case true: throw new BotArtifactError('BOT_NATIVE_ARTIFACT_SOURCE_TOO_LARGE', 502);
          case false: return new Response(body.text, { status: response.status, statusText: response.statusText, headers: response.headers });
          default: return assertNever(body);
        }
      },
    });
    const message = await client.session.message.get({ sessionID: origin.sessionId, messageID: origin.messageId }, { signal });
    if (!message || message.id !== origin.messageId || message.type !== 'assistant') throw new BotArtifactError('BOT_NATIVE_ARTIFACT_SOURCE_REQUIRED', 409);
    const calls = message.content.filter((part) => part.type === 'tool' && part.id === origin.callId);
    const [tool] = calls;
    if (calls.length !== 1 || tool?.type !== 'tool' || tool.name !== 'openchamber_render') throw new BotArtifactError('BOT_NATIVE_ARTIFACT_SOURCE_REQUIRED', 409);
    switch (tool.state.status) {
      case 'streaming': throw new BotArtifactError('BOT_NATIVE_ARTIFACT_SOURCE_INCOMPLETE', 409);
      case 'error': throw new BotArtifactError('BOT_NATIVE_ARTIFACT_SOURCE_FAILED', 409);
      case 'running':
      case 'completed': break;
      default: return assertNever(tool.state);
    }
    const args = recordedArguments(tool.state.input);
    if (args.file !== undefined || args.share !== undefined || args.answerLater === true) throw new BotArtifactError('BOT_NATIVE_ARTIFACT_PAGE_REQUIRED', 400);
    const { body, title } = normalizeRenderPageInput(args);
    const render = nativeArtifactRenderSchema.parse({
      binding, origin, body, title, kind: args.artifactKind === undefined ? 'evidence' : args.artifactKind,
      requirement: args.artifactFor, interaction: args.awaitAnswer === true ? 'awaitAnswer' : 'none',
      createdAt: tool.time.created,
    });
    switch (tool.state.status) {
      case 'running': return render;
      case 'completed': assertCompletedResult(tool.state, render); return render;
      default: return assertNever(tool.state);
    }
  };
}

function assertNever(value: never): never { throw new TypeError(`Unexpected native render source: ${String(value)}`); }
