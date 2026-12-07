import { createBotServiceCall } from './bot-service-call.js';
import { botBoundaryError } from './bot-service-contract.js';
import { botNativeCheckoutRequestSchema, botNativeCheckpointRequestSchema, botNativeCheckoutInspectionRequestSchema,
  botNativeCheckoutAdoptionRequestSchema } from './bot-service-native-checkout-contract.js';
import type { BotNativeCheckout, BotNativeCheckpointEvidence, BotNativeCheckpointRequest, BotNativeCheckoutInspectionRequest } from './bot-service-native-checkout-contract.js';
import { registeredTransferDirectorySchema } from './registered-transfer-project.js';
import type { BotUpstream, CallOptions } from './bot-services.types.js';
import type { CheckoutSnapshot, NativeCheckoutRequest, NativeCheckoutAdoptionRequest } from '../bots/production-worktree-contracts.js';
import { sameTransferSource } from '../spaces/transfer-bundle.js';
import { isFunction } from '../shared/guards.js';

export type NativeCheckpointReadRequest = NativeCheckoutRequest & Pick<BotNativeCheckpointRequest, 'checkpoint'>;
export type NativeCheckoutInspectionRequest = NativeCheckoutRequest & Pick<BotNativeCheckoutInspectionRequest, 'association'>;
export type BotNativeCheckoutAdmission = {
  readonly assertCurrent: (request: NativeCheckoutRequest | NativeCheckpointReadRequest
    | NativeCheckoutInspectionRequest | NativeCheckoutAdoptionRequest) => Promise<void>;
};

export function createAgentBotNativeCheckouts(upstream: BotUpstream, admission: BotNativeCheckoutAdmission) {
  if (!isFunction(admission?.assertCurrent)) throw new TypeError('Native checkout calls require current owner admission');
  const call = createBotServiceCall(upstream);
  const admitted = async (input: NativeCheckoutRequest) => {
    const wire = botNativeCheckoutRequestSchema.parse({ projectId: input.project.id, owner: input.owner });
    const request = Object.freeze({
      project: Object.freeze({ id: wire.projectId, path: registeredTransferDirectorySchema.parse(input.project.path) }),
      owner: wire.owner,
    });
    await admission.assertCurrent(request);
    return { request, wire };
  };
  const checked = <Result extends BotNativeCheckout | BotNativeCheckpointEvidence | null>(request: NativeCheckoutRequest, result: Result): Result => {
    if (result && result.source.projectDirectory !== request.project.path) {
      throw botBoundaryError('BOT_EXECUTION_UNRELATED_REPLY');
    }
    return result;
  };
  const associated = (input: NativeCheckoutInspectionRequest) => {
    const wire = botNativeCheckoutInspectionRequestSchema.parse({ projectId: input.project.id, owner: input.owner, association: input.association });
    const request = Object.freeze({
      project: Object.freeze({ id: wire.projectId, path: registeredTransferDirectorySchema.parse(input.project.path) }),
      owner: wire.owner, association: wire.association,
    });
    if (!sameTransferSource(request.association.source, { kind: 'native-bot-checkout', projectDirectory: request.project.path,
      projectId: request.project.id, botId: request.owner.botId, sessionId: request.owner.sessionId })) {
      throw botBoundaryError('BOT_WORK_SCOPE_MISMATCH', 409);
    }
    return { request, wire };
  };
  return Object.freeze({
    async inspect(input: NativeCheckoutInspectionRequest, options?: CallOptions): Promise<CheckoutSnapshot> {
      const { request, wire } = associated(input);
      await admission.assertCurrent(request);
      const result = await call('native-checkout-inspect', wire, options);
      await admission.assertCurrent(request);
      return result.snapshot;
    },
    async adoptIsolated(input: NativeCheckoutAdoptionRequest, options?: CallOptions): Promise<{ readonly headSha: string }> {
      const captured = associated(input);
      const wire = botNativeCheckoutAdoptionRequestSchema.parse({ ...captured.wire, resultSha: input.resultSha });
      const request = Object.freeze({ ...captured.request, resultSha: wire.resultSha });
      await admission.assertCurrent(request);
      const result = await call('native-checkout-adopt-isolated', wire, options);
      await admission.assertCurrent(request);
      return { headSha: result.headSha };
    },
    async readCheckpoint(input: NativeCheckpointReadRequest, options?: CallOptions): Promise<BotNativeCheckpointEvidence> {
      const wire = botNativeCheckpointRequestSchema.parse({ projectId: input.project.id, owner: input.owner, checkpoint: input.checkpoint });
      const request = Object.freeze({
        project: Object.freeze({ id: wire.projectId, path: registeredTransferDirectorySchema.parse(input.project.path) }),
        owner: wire.owner, checkpoint: wire.checkpoint,
      });
      await admission.assertCurrent(request);
      const result = checked(request, await call('native-checkout-read-checkpoint', wire, options));
      await admission.assertCurrent(request);
      return result;
    },
    async create(input: NativeCheckoutRequest, options?: CallOptions): Promise<BotNativeCheckout> {
      const { request, wire } = await admitted(input);
      return checked(request, await call('native-checkout-create', wire, options));
    },
    async resolve(input: NativeCheckoutRequest, options?: CallOptions): Promise<BotNativeCheckout | null> {
      const { request, wire } = await admitted(input);
      return checked(request, await call('native-checkout-resolve', wire, options));
    },
  });
}
