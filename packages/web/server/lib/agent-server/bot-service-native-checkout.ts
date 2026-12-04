import { createBotServiceCall } from './bot-service-call.js';
import { botBoundaryError } from './bot-service-contract.js';
import { botNativeCheckoutRequestSchema } from './bot-service-native-checkout-contract.js';
import type { BotNativeCheckout } from './bot-service-native-checkout-contract.js';
import { registeredTransferDirectorySchema } from './registered-transfer-project.js';
import type { BotUpstream, CallOptions } from './bot-services.types.js';
import type { NativeCheckoutRequest } from '../bots/production-worktree-contracts.js';
import { isFunction } from '../shared/guards.js';

export type BotNativeCheckoutAdmission = {
  readonly assertCurrent: (request: NativeCheckoutRequest) => Promise<void>;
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
  const checked = <Result extends BotNativeCheckout | null>(request: NativeCheckoutRequest, result: Result): Result => {
    if (result && result.source.projectDirectory !== request.project.path) {
      throw botBoundaryError('BOT_EXECUTION_UNRELATED_REPLY');
    }
    return result;
  };
  return Object.freeze({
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
