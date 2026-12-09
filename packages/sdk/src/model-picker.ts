import type { GuestPopoverAnchor } from './popover.ts';
import { readModelPickRequest, readModelPickResult } from './model-picker-boundary.ts';
import { OPENCHAMBER_SDK_API_VERSION, OPENCHAMBER_SDK_CHANNEL } from './api-version.ts';
import { HostRequestError } from './host-errors.ts';
import type { GuestCall, GuestMessage, HostReadyContext, HostRequestErrorCode, HostResultPayload } from './contract.ts';

export const GUEST_MODEL_PROVIDER_ID_MAX = 128;
export const GUEST_MODEL_ID_MAX = 256;
export const GUEST_MODEL_PICK_TIMEOUT_MS = 86_400_000;

export type GuestModelRef = {
  providerID: string;
  modelID: string;
};

export type PickModelRequest = {
  current?: GuestModelRef;
};

export type PickModelResult = {
  model: GuestModelRef | null;
};

export type GuestPickModelMessage = GuestCall<'pick-model', PickModelRequest>;
export type GuestModelPickerFeatures = { modelPicker?: true };

export type GuestModelPickerClient = {
  pickModel: (request?: PickModelRequest) => Promise<GuestModelRef | null>;
};

const isBoundedText = (value: string, max: number): boolean => (
  String(value) === value && value.length > 0 && value.length <= max
);

export const isGuestModelRef = (value: GuestModelRef | null | undefined): value is GuestModelRef => (
  value !== null && value !== undefined && Object(value) === value
  && isBoundedText(value.providerID, GUEST_MODEL_PROVIDER_ID_MAX)
  && isBoundedText(value.modelID, GUEST_MODEL_ID_MAX)
);

const isPickModelResult = (
  value: HostResultPayload | undefined,
): value is PickModelResult => Boolean(value && 'model' in value && !('picked' in value)
  && (value.model === null || (typeof value.model === 'object' && isGuestModelRef(value.model))));

export const guestModelPickerCalls = (
  send: (message: GuestPickModelMessage, timeoutMs: number) => Promise<HostResultPayload | undefined>,
  nextId: () => string,
  refuse: (code: HostRequestErrorCode, message: string) => Promise<never>,
  hostHasPicker: () => boolean,
): GuestModelPickerClient => ({
  pickModel: async (request = {}) => {
    if (!hostHasPicker()) return refuse('UNSUPPORTED', 'This OpenChamber cannot show its model picker to extensions.');
    const current = request.current;
    if (current !== undefined && !isGuestModelRef(current)) return refuse('HOST_REJECTED', 'current needs a providerID and a modelID.');
    const result = await send({
      channel: OPENCHAMBER_SDK_CHANNEL,
      v: OPENCHAMBER_SDK_API_VERSION,
      type: 'pick-model',
      id: nextId(),
      payload: current ? { current: { providerID: current.providerID, modelID: current.modelID } } : {},
    }, GUEST_MODEL_PICK_TIMEOUT_MS);
    if (!isPickModelResult(result)) return refuse('HOST_REJECTED', 'Host did not return a model choice.');
    return result.model;
  },
});

export type GuestModelCatalog = readonly {
  readonly id: string;
  readonly name: string;
  readonly provider?: string;
  readonly variants: readonly string[];
}[];

export const GUEST_MODEL_ID = /^[^/\s]+\/[^\s]+$/;
export const GUEST_MODEL_PICK_LABEL_MAX = 120;
const GUEST_ANCHORED_MODEL_PICK_TIMEOUT_MS = 1_800_000;
const GUEST_OPENCODE_RESTART_TIMEOUT_MS = 120_000;

/** The picker drawn under an extension's own trigger, with an optional "none" row and a recommended model. */
export type ModelPickRequest = {
  readonly anchor: GuestPopoverAnchor;
  readonly value: string | null;
  readonly none?: { readonly label: string };
  readonly recommended?: string;
};
export type ModelPickResult =
  | { readonly picked: true; readonly model: string | null }
  | { readonly picked: false };

export type AnchoredModelPickerClient = {
  pickModelAt: (request: ModelPickRequest) => Promise<ModelPickResult>;
  restartOpenCode: () => Promise<void>;
};

export const guestAnchoredModelPickerCalls = (
  send: (message: Extract<GuestMessage, { type: 'model-pick' | 'opencode-restart' }>, timeoutMs: number) => Promise<HostResultPayload | undefined>,
  nextId: () => string,
  getFeatures: () => HostReadyContext['features'],
): AnchoredModelPickerClient => {
  const envelope: Pick<GuestMessage, 'channel' | 'v'> = { channel: OPENCHAMBER_SDK_CHANNEL, v: OPENCHAMBER_SDK_API_VERSION };
  return {
    pickModelAt: async (payload) => {
      if (getFeatures()?.modelPicker !== true) {
        throw new HostRequestError('UNSUPPORTED', 'This host does not support a model picker.');
      }
      const request = readModelPickRequest(payload);
      if (request === null) {
        throw new HostRequestError('HOST_REJECTED', 'Model picker requests need a bounded anchor, provider/model IDs and a label of 1 to 120 characters.');
      }
      const result = readModelPickResult(await send({ ...envelope, type: 'model-pick', id: nextId(), payload: request }, GUEST_ANCHORED_MODEL_PICK_TIMEOUT_MS));
      if (result === null) throw new HostRequestError('HOST_REJECTED', 'Host returned an invalid model selection.');
      return result;
    },
    restartOpenCode: () => {
      if (getFeatures()?.restartOpenCode !== true) {
        return Promise.reject(new HostRequestError('UNSUPPORTED', 'This host does not support restarting OpenCode.'));
      }
      return send({ ...envelope, type: 'opencode-restart', id: nextId(), payload: {} }, GUEST_OPENCODE_RESTART_TIMEOUT_MS).then(() => undefined);
    },
  };
};
