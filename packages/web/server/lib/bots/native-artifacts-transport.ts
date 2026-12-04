import { z } from 'zod';
import {
  artifactChunkInputSchema, artifactChunkReplySchema, artifactPullInputSchema, artifactPullReplyFor,
  BOT_ARTIFACT_INPUT_BYTES,
} from '../agent-server/bot-artifact-service-contract.js';
import { createArtifactPullTransport, serializeArtifactReply } from '../agent-server/bot-artifact-services.js';
import type { JsonValue } from '../shared/json-values.js';
import { artifactIdFor, BOT_ARTIFACT_CHUNK_BYTES, BotArtifactError } from './artifacts-contract.js';
import {
  assertNativeArtifactSource, nativeArtifactBindingSchema, nativeArtifactManifestSchema,
  nativeArtifactOriginSchema, nativeArtifactRenderSchema,
} from './native-artifacts-contract.js';
import type { NativeArtifactManifest } from './native-artifacts-contract.js';
import { assertNativeArtifactCurrent, withNativeArtifactCurrent } from './native-artifacts.js';
import type { createNativeArtifacts, NativeArtifactAdmission } from './native-artifacts.js';

const nativeArtifactTransportScopeFields = {
  binding: nativeArtifactBindingSchema, origin: nativeArtifactOriginSchema,
};
export const nativeArtifactTransportScopeSchema = z.object(nativeArtifactTransportScopeFields)
  .strict().refine(({ binding, origin }) => binding.sessionId === origin.sessionId);
export type NativeArtifactTransportScope = z.output<typeof nativeArtifactTransportScopeSchema>;
const pullInput = artifactPullInputSchema.omit({ binding: true }).extend({
  ...nativeArtifactTransportScopeFields, offset: z.literal(0).default(0),
}).strict();
const chunkInput = artifactChunkInputSchema.omit({ binding: true }).extend(nativeArtifactTransportScopeFields).strict();
const pullReply = artifactPullReplyFor(nativeArtifactManifestSchema);
const requestSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('pull'), input: pullInput }),
  z.object({ operation: z.literal('chunk'), input: chunkInput }),
]);
export const nativeArtifactCaptureScope = ({ binding, origin }: NativeArtifactTransportScope) =>
  ['native-render', binding.sessionId, binding.producingScope, origin.messageId, origin.callId];
type Request = (operation: 'pull' | 'chunk', body: string, signal: AbortSignal) => Promise<JsonValue>;

export function createNativeArtifactTransport({ request }: { readonly request: Request }) {
  return createArtifactPullTransport({ request, codec: { pullInput, chunkInput, pullReply } });
}
type Transport = ReturnType<typeof createNativeArtifactTransport>;
type ServiceOptions = {
  readonly scope: NativeArtifactTransportScope;
  readonly admission: NativeArtifactAdmission;
  readonly assertAuthenticated: () => Promise<void>;
  readonly capture: {
    readonly manifest: (scope: readonly string[], id: string) => Promise<NativeArtifactManifest>;
    readonly chunk: (manifest: NativeArtifactManifest, offset: number) => Promise<Uint8Array>;
  };
};
type CaptureReader = ServiceOptions['capture'];
type CaptureRequest = z.output<typeof requestSchema>;
type CaptureService = {
  readonly request: (operation: 'pull' | 'chunk', body: string, signal: AbortSignal) => Promise<Awaited<ReturnType<typeof capturedReply>>>;
};

function parseRequest(operation: 'pull' | 'chunk', body: string) {
  if (Buffer.byteLength(body) > BOT_ARTIFACT_INPUT_BYTES) throw new BotArtifactError('BOT_ARTIFACT_INPUT_INVALID', 400);
  return requestSchema.parse({ operation, input: JSON.parse(body) });
}

async function capturedReply(request: CaptureRequest, capture: CaptureReader, manifest: NativeArtifactManifest) {
  let reply;
  switch (request.operation) {
    case 'pull': reply = pullReply.parse({ entries: [manifest], nextOffset: null }); break;
    case 'chunk': {
      const chunk = request.input;
      if (chunk.id !== manifest.metadata.id || chunk.callId !== chunk.origin.callId || chunk.offset >= manifest.payloadBytes) {
        throw new BotArtifactError('BOT_ARTIFACT_CHUNK_INVALID', 400);
      }
      const bytes = await capture.chunk(manifest, chunk.offset);
      if (bytes.byteLength !== Math.min(BOT_ARTIFACT_CHUNK_BYTES, manifest.payloadBytes - chunk.offset)) {
        throw new BotArtifactError('BOT_ARTIFACT_CHUNK_MISMATCH', 502);
      }
      reply = artifactChunkReplySchema.parse({ id: manifest.metadata.id, payloadDigest: manifest.payloadDigest,
        offset: chunk.offset, data: Buffer.from(bytes).toString('base64') });
      break;
    }
    default: return assertNever(request);
  }
  serializeArtifactReply(reply);
  return reply;
}

export function createNativeArtifactDataService({ capture }: { readonly capture: CaptureReader }): CaptureService {
  return { request: async (operation, body, signal) => {
    signal.throwIfAborted();
    const request = parseRequest(operation, body);
    const { binding, origin } = request.input;
    const manifest = nativeArtifactManifestSchema.parse(await capture.manifest(nativeArtifactCaptureScope({ binding, origin }), artifactIdFor(origin)));
    if (JSON.stringify(manifest.binding) !== JSON.stringify(binding) || JSON.stringify(manifest.metadata.source) !== JSON.stringify(origin)) {
      throw new BotArtifactError('BOT_ARTIFACT_BINDING_MISMATCH', 403);
    }
    signal.throwIfAborted();
    const reply = await capturedReply(request, capture, manifest);
    signal.throwIfAborted();
    return reply;
  } };
}

export function createNativeArtifactService(options: ServiceOptions): CaptureService {
  const scope = nativeArtifactTransportScopeSchema.parse(options.scope);
  return { request: async (operation, body, signal) => {
    await options.assertAuthenticated();
    signal.throwIfAborted();
    const request = parseRequest(operation, body);
    const { input } = request;
    if (JSON.stringify(input.binding) !== JSON.stringify(scope.binding) || JSON.stringify(input.origin) !== JSON.stringify(scope.origin)) {
      throw new BotArtifactError('BOT_ARTIFACT_BINDING_MISMATCH', 403);
    }
    const verified = nativeArtifactRenderSchema.parse(await options.admission.readVerifiedRender(scope.origin));
    if (JSON.stringify(scope.binding) !== JSON.stringify(verified.binding)) throw new BotArtifactError('BOT_NATIVE_ARTIFACT_SOURCE_MISMATCH', 403);
    return withNativeArtifactCurrent(options.admission, scope.origin.sessionId, async (current) => {
      signal.throwIfAborted();
      const manifest = nativeArtifactManifestSchema.parse(await options.capture.manifest(nativeArtifactCaptureScope(scope), artifactIdFor(scope.origin)));
      assertNativeArtifactSource(manifest, verified, scope.origin);
      assertNativeArtifactCurrent(scope.binding, manifest.metadata.requirement, current);
      const reply = await capturedReply(request, options.capture, manifest);
      signal.throwIfAborted();
      return reply;
    });
  } };
}

export async function collectNativeArtifact({ scope: rawScope, transport, admission, artifacts, signal }: {
  readonly scope: NativeArtifactTransportScope;
  readonly transport: Transport;
  readonly admission: NativeArtifactAdmission;
  readonly artifacts: Pick<ReturnType<typeof createNativeArtifacts>, 'attach'>;
  readonly signal?: AbortSignal;
}) {
  const scope = nativeArtifactTransportScopeSchema.parse(rawScope);
  signal?.throwIfAborted();
  const verified = nativeArtifactRenderSchema.parse(await admission.readVerifiedRender(scope.origin));
  if (JSON.stringify(scope.binding) !== JSON.stringify(verified.binding) || JSON.stringify(scope.origin) !== JSON.stringify(verified.origin)) {
    throw new BotArtifactError('BOT_NATIVE_ARTIFACT_SOURCE_MISMATCH', 403);
  }
  await withNativeArtifactCurrent(admission, scope.origin.sessionId, async (current) => {
    assertNativeArtifactCurrent(scope.binding, verified.requirement, current);
  });
  const page = pullReply.parse(await transport.pull({ ...scope, offset: 0 }, signal));
  const [manifest] = page.entries;
  if (page.nextOffset !== null || !manifest) throw new BotArtifactError('BOT_ARTIFACT_PAGE_INVALID', 502);
  assertNativeArtifactSource(manifest, verified, scope.origin);
  const bytes = Buffer.alloc(manifest.payloadBytes);
  for (let offset = 0; offset < bytes.length; offset += BOT_ARTIFACT_CHUNK_BYTES) {
    signal?.throwIfAborted();
    const reply = artifactChunkReplySchema.parse(await transport.chunk({
      ...scope, id: manifest.metadata.id, callId: scope.origin.callId, offset,
    }, signal));
    const chunk = Buffer.from(reply.data, 'base64');
    if (reply.id !== manifest.metadata.id || reply.payloadDigest !== manifest.payloadDigest || reply.offset !== offset
      || chunk.length !== Math.min(BOT_ARTIFACT_CHUNK_BYTES, bytes.length - offset)) {
      throw new BotArtifactError('BOT_ARTIFACT_CHUNK_MISMATCH', 502);
    }
    bytes.set(chunk, offset);
  }
  signal?.throwIfAborted();
  return artifacts.attach(scope.origin, { manifest, bytes, publication: 'captured' });
}

function assertNever(value: never): never { throw new TypeError(`Unexpected native artifact operation: ${String(value)}`); }
