import { z } from 'zod';
import { nativeBotCheckoutSourceSchema } from '../spaces/transfer-bundle.js';
import {
  artifactAssetSchema, artifactBodySchema, artifactCallSchema, artifactDigestSchema, artifactHash,
  artifactIdFor, artifactIdSchema, artifactKindSchema, artifactManifestSchema, artifactMetadataSchema,
  artifactRequirementSchema, artifactText, artifactPayloadSchema, BOT_ARTIFACT_PAYLOAD_BYTES, assertArtifactPayload, BotArtifactError,
} from './artifacts-contract.js';
import type { BotArtifactAsset } from './artifacts-contract.js';

export const nativeArtifactOriginSchema = artifactCallSchema.extend({ messageId: artifactText }).strict();
export const nativeArtifactBindingSchema = z.object({
  kind: z.literal('native-work'), projectId: artifactText, botId: artifactText, sessionId: artifactText,
  directory: z.string().min(1).max(4096), spaceId: z.string().regex(/^[a-f0-9]{12}$/),
  source: nativeBotCheckoutSourceSchema, producingScope: artifactDigestSchema,
}).strict().refine((binding) => binding.source.projectId === binding.projectId
  && binding.source.botId === binding.botId && binding.source.sessionId === binding.sessionId);
const nativeArtifactInteractionSchema = z.enum(['none', 'awaitAnswer']);
export const nativeArtifactRenderSchema = z.object({
  binding: nativeArtifactBindingSchema, origin: nativeArtifactOriginSchema, body: artifactBodySchema,
  kind: artifactKindSchema, requirement: artifactRequirementSchema, title: z.string().min(1).max(120),
  interaction: nativeArtifactInteractionSchema, createdAt: z.number().int().nonnegative(),
}).strict().refine((render) => render.origin.sessionId === render.binding.sessionId);
export const nativeArtifactMetadataSchema = artifactMetadataSchema.omit({ source: true, file: true }).extend({
  source: nativeArtifactOriginSchema, requirement: artifactRequirementSchema,
  interaction: nativeArtifactInteractionSchema,
}).strict();
export const nativeArtifactReadSchema = z.object({
  artifact: nativeArtifactMetadataSchema,
  payload: artifactPayloadSchema.options[0],
}).strict().refine((read) => Buffer.byteLength(JSON.stringify(read)) <= BOT_ARTIFACT_PAYLOAD_BYTES);
export const nativeArtifactManifestSchema = artifactManifestSchema.omit({ binding: true, metadata: true }).extend({
  binding: nativeArtifactBindingSchema, metadata: nativeArtifactMetadataSchema,
}).strict().refine((manifest) => manifest.metadata.source.sessionId === manifest.binding.sessionId
  && manifest.metadata.id === artifactIdFor(manifest.metadata.source));
export type NativeArtifactBinding = z.output<typeof nativeArtifactBindingSchema>;
export type NativeArtifactOrigin = z.output<typeof nativeArtifactOriginSchema>;
export type NativeArtifactRender = z.output<typeof nativeArtifactRenderSchema>;
export type NativeArtifactManifest = z.output<typeof nativeArtifactManifestSchema>;
export type NativeArtifactSnapshot = {
  readonly manifest: NativeArtifactManifest; readonly bytes: Uint8Array; readonly publication: 'captured';
};

export function nativeArtifactInput(render: NativeArtifactRender) {
  const { binding, body, kind, requirement, title, interaction, origin, createdAt } = render;
  return {
    binding,
    metadata: { id: artifactIdFor(origin), kind, requirement, title, createdAt, source: origin, interaction },
    inputDigest: artifactHash(JSON.stringify({ binding, body, kind, title, interaction, requirement })),
  };
}

export const nativeArtifactAdmissionReceiptSchema = z.object({
  binding: nativeArtifactBindingSchema,
  metadata: z.object({
    id: artifactIdSchema, kind: artifactKindSchema, requirement: artifactRequirementSchema, title: z.string().min(1).max(120),
    createdAt: z.number().int().nonnegative(), source: nativeArtifactOriginSchema,
    interaction: nativeArtifactInteractionSchema,
  }).strict(),
  inputDigest: artifactDigestSchema,
}).strict().refine((receipt) => receipt.metadata.source.sessionId === receipt.binding.sessionId);
export type NativeArtifactAdmissionReceipt = z.output<typeof nativeArtifactAdmissionReceiptSchema>;

export const nativeArtifactAdmissionReceipt = (render: NativeArtifactRender) =>
  nativeArtifactAdmissionReceiptSchema.parse(nativeArtifactInput(render));

export function assertNativeArtifactSource(manifest: NativeArtifactManifest, verified: NativeArtifactRender, origin: NativeArtifactOrigin) {
  const expected = nativeArtifactInput(verified);
  if (JSON.stringify(manifest.binding) !== JSON.stringify(expected.binding)
    || JSON.stringify(manifest.metadata.source) !== JSON.stringify(origin)
    || JSON.stringify(verified.origin) !== JSON.stringify(origin)
    || manifest.metadata.createdAt !== verified.createdAt || manifest.inputDigest !== expected.inputDigest) {
    throw new BotArtifactError('BOT_NATIVE_ARTIFACT_SOURCE_MISMATCH', 403);
  }
}

export function assertNativeArtifactPayload(manifest: NativeArtifactManifest, bytes: Uint8Array) {
  const payload = assertArtifactPayload(manifest, bytes);
  switch (payload.version) {
    case 1: return payload;
    case 2: throw new BotArtifactError('BOT_NATIVE_ARTIFACT_PAGE_REQUIRED', 400);
    default: return assertNever(payload);
  }
}

export function captureNativeArtifact(raw: unknown, assets: readonly BotArtifactAsset[] = []): NativeArtifactSnapshot {
  const render = nativeArtifactRenderSchema.parse(raw);
  const parsedAssets = z.array(artifactAssetSchema).max(256).parse(assets);
  const bytes = Buffer.from(JSON.stringify({ version: 1, body: render.body, assets: parsedAssets }));
  const input = nativeArtifactInput(render);
  const manifest = nativeArtifactManifestSchema.parse({
    version: 1, ...input,
    metadata: { ...input.metadata, incompleteAssets: parsedAssets.filter((asset) => asset.status !== 'ready') },
    payloadDigest: artifactHash(bytes), payloadBytes: bytes.length,
  });
  assertNativeArtifactPayload(manifest, bytes);
  return { manifest, bytes, publication: 'captured' };
}

function assertNever(value: never): never { throw new TypeError(`Unexpected native artifact payload: ${String(value)}`); }
