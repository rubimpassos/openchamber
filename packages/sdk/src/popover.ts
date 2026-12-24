import type { GuestBlockCall, JsonValue } from './contract.ts';
import { readGuestPopoverAnchor } from './popover-boundary.ts';

export const GUEST_POPOVER_ID = /^[A-Za-z0-9_-]{1,80}$/;
export const GUEST_POPOVER_COORDINATE_MAX = 100_000;
export const GUEST_POPOVER_WIDTH_MIN = 160;
export const GUEST_POPOVER_WIDTH_MAX = 640;
export const GUEST_POPOVER_HEIGHT_MIN = 48;
export const GUEST_POPOVER_HEIGHT_MAX = 480;
export const GUEST_POPOVER_DATA_MAX = 16_000;
export const GUEST_POPOVER_DATA_DEPTH_MAX = 32;
export const GUEST_POPOVER_SIDES = ['left', 'right', 'top', 'bottom'] as const;

export type GuestPopoverSide = (typeof GUEST_POPOVER_SIDES)[number];
export type GuestPopoverAnchor = { x: number; y: number; width: number; height: number };
export type GuestPopoverRequest = {
  id: string;
  anchor: GuestPopoverAnchor;
  width: number;
  height: number;
  side?: GuestPopoverSide;
  focus?: boolean;
  data: JsonValue;
};
export type GuestPopoverContext = { id: string; data: JsonValue };
export const GUEST_POPOVER_CLOSE_REASONS = ['escape', 'outside', 'anchor', 'owner', 'closed', 'replaced'] as const;
export type GuestPopoverClosedEvent = { id: string; reason: (typeof GUEST_POPOVER_CLOSE_REASONS)[number] };

const hasBoundedJsonTree = (value: JsonValue, depth = 0, budget = { remaining: GUEST_POPOVER_DATA_MAX }): boolean => {
  if (--budget.remaining < 0 || depth >= GUEST_POPOVER_DATA_DEPTH_MAX) return false;
  if (value === null) return true;
  const children = Array.isArray(value) ? value : Object(value) === value ? Object.values(value) : [];
  for (const item of children) {
    if (!hasBoundedJsonTree(item, depth + 1, budget)) return false;
  }
  return true;
};

const isFiniteJson = (value: JsonValue): boolean => {
  if (value === null || value === true || value === false) return true;
  if (Array.isArray(value)) return Object.keys(value).every((key) => /^(0|[1-9]\d*)$/.test(key) && Number(key) < value.length)
    && value.every(isFiniteJson);
  if (Object(value) === value) {
    const prototype = Object.getPrototypeOf(value);
    return (prototype === null || prototype === Object.prototype) && Object.values(value).every(isFiniteJson);
  }
  return String(value) === value || Number.isFinite(value);
};

export const isGuestPopoverRequest = (request: GuestPopoverRequest): boolean => {
  try {
    if (String(request.id) !== request.id || !GUEST_POPOVER_ID.test(request.id)
    || readGuestPopoverAnchor(request.anchor) === null
    || !Number.isInteger(request.width) || request.width < GUEST_POPOVER_WIDTH_MIN || request.width > GUEST_POPOVER_WIDTH_MAX
    || !Number.isInteger(request.height) || request.height < GUEST_POPOVER_HEIGHT_MIN || request.height > GUEST_POPOVER_HEIGHT_MAX
    || (request.side !== undefined && !GUEST_POPOVER_SIDES.includes(request.side))
    || (request.focus !== undefined && request.focus !== true && request.focus !== false)
    || !hasBoundedJsonTree(request.data) || !isFiniteJson(request.data)) return false;
    return JSON.stringify(request.data).length <= GUEST_POPOVER_DATA_MAX;
  } catch {
    return false;
  }
};

/** Characters of a host-drawn tooltip; longer text is refused (the guest helper cuts it first). */
export const GUEST_TOOLTIP_TEXT_MAX = 4_000;
/**
 * A tooltip the host draws over an element of the frame, in the app's own
 * tooltip style. `anchor` is the element's rect in the frame's CSS pixels
 * (`getBoundingClientRect()`); `text` keeps its line breaks.
 */
export type GuestTooltipRequest = { text: string; anchor: GuestPopoverAnchor; side?: GuestPopoverSide };

type ClosableFrame = {
  surface?: string;
  popover?: { id: string } | undefined;
  block?: Pick<GuestBlockCall, 'name' | 'placement'> | undefined;
} | null;

export const guestPopoverBlockName = (ready: ClosableFrame): string | null => (
  ready?.surface === 'block' && ready.block?.placement === 'popover' ? ready.block.name : null
);

export const guestPopoverEscapeHandler = (ready: () => ClosableFrame, close: (id: string) => void) => (event: Event): void => {
  if (!('key' in event) || event.key !== 'Escape') return;
  const frame = ready();
  const id = frame?.surface === 'popover' ? frame.popover?.id : guestPopoverBlockName(frame);
  if (!id) return;
  event.preventDefault();
  close(id);
};
