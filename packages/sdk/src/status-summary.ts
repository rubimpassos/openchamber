import { OPENCHAMBER_SDK_API_VERSION, OPENCHAMBER_SDK_CHANNEL } from './api-version.ts';
import type { GuestCall, HostRequestErrorCode } from './contract.ts';

export const GUEST_STATUS_SUMMARY_ITEMS_MAX = 4;
export const GUEST_STATUS_SUMMARY_TEXT_MAX = 16;
export const GUEST_STATUS_SUMMARY_LABEL_MAX = 60;
/** A Remixicon name, as in `panel.icon`; package SVG paths are not accepted here. */
export const GUEST_STATUS_SUMMARY_ICON = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const GUEST_STATUS_SUMMARY_TONES = ['muted', 'info', 'success', 'warning', 'error'] as const;

export type GuestStatusSummaryTone = typeof GUEST_STATUS_SUMMARY_TONES[number];

/**
 * One readout on a status section's header, beside the title, shown folded
 * and expanded alike. `text` is the value (`2/5`), `icon` names what it
 * counts, and `label` is the accessible name and tooltip (`2 of 5 todos done`).
 */
export type GuestStatusSummaryItem = {
  text: string;
  icon?: string;
  label?: string;
  tone?: GuestStatusSummaryTone;
};

const ITEM_KEYS = ['text', 'icon', 'label', 'tone'];

const isBoundedText = (value: string | undefined, max: number): boolean => (
  String(value) === value && value.length >= 1 && value.length <= max
);

/**
 * Guest-side fast-fail guard for `setStatusSummary`. The host zod schema is
 * still authoritative because JavaScript callers can bypass this SDK method.
 */
export const isGuestStatusSummary = (items: GuestStatusSummaryItem[]): boolean => {
  // The public type is precise, but this boundary also receives untyped JavaScript callers.
  if (!Array.isArray(items) || items.length > GUEST_STATUS_SUMMARY_ITEMS_MAX) return false;
  return items.every((item) => (
    Object(item) === item && !Array.isArray(item)
    && Object.keys(item).every((key) => ITEM_KEYS.includes(key))
    && isBoundedText(item.text, GUEST_STATUS_SUMMARY_TEXT_MAX)
    && (item.label === undefined || isBoundedText(item.label, GUEST_STATUS_SUMMARY_LABEL_MAX))
    && (item.icon === undefined || (String(item.icon) === item.icon && GUEST_STATUS_SUMMARY_ICON.test(item.icon)))
    && (item.tone === undefined || GUEST_STATUS_SUMMARY_TONES.some((tone) => tone === item.tone))
  ));
};

export const GUEST_STATUS_SUMMARY_MAX = 60;

export type GuestStatusSummaryFeatures = {
  statusSummary?: true;
};

export type GuestStatusSummaryMessage = GuestCall<'status-summary', { summary: string | null; scope: number } | { items: GuestStatusSummaryItem[] }>;

export type GuestStatusSummaryClient = {
  setStatusSummary: (summary: string | null | undefined | GuestStatusSummaryItem[]) => Promise<void>;
};

export type NormalizedGuestStatusSummary =
  | { ok: true; summary: string | null }
  | { ok: false; message: string };

export const normalizeGuestStatusSummary = (
  summary: string | null | undefined,
): NormalizedGuestStatusSummary => {
  if (summary === null || summary === undefined) {
    return { ok: true, summary: null };
  }
  if (typeof summary !== 'string') {
    return {
      ok: false,
      message: `Status summary must be a string of 1 to ${GUEST_STATUS_SUMMARY_MAX} characters, or null.`,
    };
  }
  const trimmed = summary.trim();
  if (trimmed.length === 0) {
    return { ok: true, summary: null };
  }
  if (trimmed.length > GUEST_STATUS_SUMMARY_MAX) {
    return {
      ok: false,
      message: `Status summary must be at most ${GUEST_STATUS_SUMMARY_MAX} characters.`,
    };
  }
  return { ok: true, summary: trimmed };
};

export const guestStatusSummaryCalls = (
  request: (message: GuestStatusSummaryMessage) => Promise<void>,
  nextId: () => string,
  refuse: (code: HostRequestErrorCode, message: string) => Promise<never>,
  isSupported: () => boolean,
  currentScope: () => number | undefined,
): GuestStatusSummaryClient => ({
  setStatusSummary: (summary) => {
    if (isSupported() && Array.isArray(summary)) {
      if (!isGuestStatusSummary(summary)) {
        return refuse('HOST_REJECTED', 'A status summary has at most four items with short text, a Remixicon name and a known tone.');
      }
      return request({
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: 'status-summary',
        id: nextId(),
        payload: { items: summary },
      });
    }
    const scope = isSupported() ? currentScope() : undefined;
    if (scope === undefined || Array.isArray(summary)) {
      return refuse('UNSUPPORTED', 'This host does not support status summaries.');
    }
    const normalized = normalizeGuestStatusSummary(summary);
    if (!normalized.ok) {
      return refuse('HOST_REJECTED', normalized.message);
    }
    return request({
      channel: OPENCHAMBER_SDK_CHANNEL,
      v: OPENCHAMBER_SDK_API_VERSION,
      type: 'status-summary',
      id: nextId(),
      payload: { summary: normalized.summary, scope },
    });
  },
});
