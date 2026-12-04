import path from 'node:path';
import { isFunction } from '../shared/guards.js';
import { BotArtifactError } from './artifacts-contract.js';
import type { BotArtifactBody } from './artifacts-contract.js';
import type { BotRenderCaptureContext, BotRenderCaptureInput } from './artifacts-capture.js';
import { captureArtifactImages } from './artifacts-images.js';
import { createArtifactSnapshotStore } from './artifacts-store.js';
import type { createBotArtifactStore } from './artifacts-store.js';
import {
  assertNativeArtifactPayload, assertNativeArtifactSource, captureNativeArtifact, nativeArtifactManifestSchema,
  nativeArtifactAdmissionReceipt, nativeArtifactAdmissionReceiptSchema, nativeArtifactOriginSchema, nativeArtifactRenderSchema,
} from './native-artifacts-contract.js';
import type { NativeArtifactAdmissionReceipt, NativeArtifactManifest, NativeArtifactOrigin } from './native-artifacts-contract.js';
import { assertNativeArtifactCurrent, withNativeArtifactCurrent } from './native-artifacts.js';
import type { NativeArtifactAdmission } from './native-artifacts.js';
import { nativeArtifactCaptureScope } from './native-artifacts-transport.js';

type PageInput = Extract<BotRenderCaptureInput, { readonly body: BotArtifactBody }>;
export type NativeArtifactReference = NativeArtifactManifest['metadata'] & { readonly publication: 'captured' };
type Execution = { readonly spaceId: string; readonly directory: string };
type Options = {
  readonly dataDir: string;
  readonly execution: Execution | ((sessionId: string) => Promise<Execution>);
  readonly admission: NativeArtifactAdmission | {
    readonly receipt: (origin: NativeArtifactOrigin, signal?: AbortSignal) => Promise<NativeArtifactAdmissionReceipt>;
  };
  readonly onCaptured: (manifest: NativeArtifactManifest) => Promise<void>;
  readonly fsImpl?: Parameters<typeof createBotArtifactStore>[0]['fsImpl'];
};

export function createNativeArtifactCapture({ dataDir, execution, admission, onCaptured, fsImpl }: Options) {
  const storeOptions = {
    directory: path.join(dataDir, 'bots', 'artifact-captures'),
    manifestSchema: nativeArtifactManifestSchema, assertPayload: assertNativeArtifactPayload,
  };
  const store = createArtifactSnapshotStore(fsImpl ? { ...storeOptions, fsImpl } : storeOptions);
  const capture = async (input: PageInput, context: BotRenderCaptureContext): Promise<NativeArtifactReference | null> => {
    if (input.artifactFor === undefined) return null;
    const origin = nativeArtifactOriginSchema.parse({ sessionId: context.sessionId, messageId: context.messageId, callId: context.callId });
    if (input.share !== undefined || input.answerLater === true) throw new BotArtifactError('BOT_NATIVE_ARTIFACT_PAGE_REQUIRED', 400);
    context.signal?.throwIfAborted();
    const receipt = nativeArtifactAdmissionReceiptSchema.parse('receipt' in admission
      ? await admission.receipt(origin, context.signal)
      : nativeArtifactAdmissionReceipt(nativeArtifactRenderSchema.parse(await admission.readVerifiedRender(origin))));
    const render = nativeArtifactRenderSchema.parse({
      binding: receipt.binding, origin, createdAt: receipt.metadata.createdAt, body: input.body, title: input.title,
      kind: input.artifactKind === undefined ? 'evidence' : input.artifactKind, requirement: input.artifactFor,
      interaction: input.awaitAnswer === true ? 'awaitAnswer' : 'none',
    });
    const identity = nativeArtifactAdmissionReceipt(render);
    if (JSON.stringify(identity) !== JSON.stringify(receipt)) {
      throw new BotArtifactError('BOT_NATIVE_ARTIFACT_SOURCE_MISMATCH', 403);
    }
    const assertExecution = async () => {
      const current = isFunction(execution) ? await execution(origin.sessionId) : execution;
      if (render.binding.sessionId !== origin.sessionId || render.binding.directory !== context.directory
        || current.directory !== render.binding.directory || current.spaceId !== render.binding.spaceId) {
        throw new BotArtifactError('BOT_ARTIFACT_BINDING_MISMATCH', 403);
      }
      context.signal?.throwIfAborted();
      return current;
    };
    const write = async () => {
      const current = await assertExecution();
      return store.capture(nativeArtifactCaptureScope({ binding: render.binding, origin }),
        { id: identity.metadata.id, inputDigest: identity.inputDigest }, async () => {
          const assets = await captureArtifactImages(render.body, {
            directory: current.directory, temporaryRoot: path.join(dataDir, 'bots', 'artifact-capture-temporary'),
          });
          await assertExecution();
          return captureNativeArtifact(render, assets);
        });
    };
    const manifest = 'receipt' in admission ? await write()
      : await withNativeArtifactCurrent(admission, origin.sessionId, async (current) => {
        assertNativeArtifactCurrent(render.binding, render.requirement, current);
        return write();
      });
    context.signal?.throwIfAborted();
    assertNativeArtifactSource(manifest, render, origin);
    await onCaptured(manifest);
    context.signal?.throwIfAborted();
    return { ...manifest.metadata, publication: 'captured' };
  };
  return { capture, manifest: store.manifest, chunk: store.chunk };
}
