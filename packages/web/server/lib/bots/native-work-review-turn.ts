import { z } from 'zod';
import { readDispatchOutcome } from '../dispatch-results/runtime.js';
import { BotServiceError } from './services/contracts.js';

export const NATIVE_REVIEW_RECORD_LIMIT = 50;
export const NATIVE_REVIEW_OUTPUT_BYTES = 128 * 1024;
const header = z.object({ id: z.string().min(1), type: z.string().min(1) });
const page = z.object({ data: z.array(z.unknown()).max(NATIVE_REVIEW_RECORD_LIMIT) });
const user = header.extend({ type: z.literal('user'), text: z.string() });
const assistant = header.extend({
  type: z.literal('assistant'),
  time: z.object({ created: z.number().finite(), completed: z.number().finite() }),
  finish: z.literal('stop'),
  error: z.null().optional(),
  content: z.array(z.unknown()),
});
const text = z.object({ type: z.literal('text'), text: z.string() });
const idle = header.extend({ type: z.literal('idle'), outcome: z.literal('succeeded') });
const selectionRecord = (type: string) => type === 'model-switched' || type === 'agent-switched';
type Selection = {
  readonly model: { readonly providerID: string; readonly modelID: string };
  readonly agent: string; readonly variant?: string | undefined;
};
const nativeSelection = z.object({
  agent: z.string(), model: z.object({ providerID: z.string(), id: z.string(), variant: z.string().optional() }),
});

export function refuseNativeReview(code: string): never {
  throw new BotServiceError(code, 'The independent review could not be verified. No judgment source was admitted.');
}

export function verifyNativeReviewSelection(input: unknown, expected: Selection): void {
  const selected = nativeSelection.parse(input);
  if (selected.agent !== expected.agent || selected.model.providerID !== expected.model.providerID
    || selected.model.id !== expected.model.modelID || selected.model.variant !== expected.variant) {
    refuseNativeReview('BOT_NATIVE_REVIEW_SELECTION_CHANGED');
  }
}

export function readNativeReviewTurn(input: unknown, expected: { readonly promptId: string; readonly prompt: string; readonly selection: Selection }) {
  const records = page.parse(input).data;
  const headers = records.map((record) => header.parse(record));
  if (new Set(headers.map((record) => record.id)).size !== headers.length) refuseNativeReview('BOT_NATIVE_REVIEW_MIXED_TURN');
  const promptIndex = headers.findIndex((record) => record.id === expected.promptId);
  if (promptIndex < 0) refuseNativeReview('BOT_NATIVE_REVIEW_INCOMPLETE');
  const prompt = user.parse(records[promptIndex]);
  if (prompt.text !== expected.prompt) refuseNativeReview('BOT_NATIVE_REVIEW_CONTEXT_MISMATCH');
  if (headers.slice(promptIndex + 1).some((record) => !selectionRecord(record.type))
    || headers.slice(0, promptIndex).some((record) => record.type !== 'assistant' && record.type !== 'idle')
    || headers.filter((record) => record.type === 'idle').length !== 1) {
    refuseNativeReview('BOT_NATIVE_REVIEW_MIXED_TURN');
  }
  const outcome = readDispatchOutcome(records, 0, null, { withText: true });
  if (!outcome || outcome.state !== 'completed' || headers[0]?.type !== 'idle') refuseNativeReview('BOT_NATIVE_REVIEW_INCOMPLETE');
  const ended = idle.parse(records[0]);
  for (const [index, record] of headers.entries()) {
    if (record.type !== 'assistant') continue;
    const content = z.object({ content: z.array(z.object({ type: z.string() })) }).parse(records[index]).content;
    if (content.some((part) => part.type !== 'text' && part.type !== 'reasoning')) refuseNativeReview('BOT_NATIVE_REVIEW_TOOLS_UNAVAILABLE');
  }
  const replyIndex = headers.findIndex((record) => record.type === 'assistant');
  if (replyIndex < 1 || replyIndex >= promptIndex) refuseNativeReview('BOT_NATIVE_REVIEW_INCOMPLETE');
  const reply = assistant.parse(records[replyIndex]);
  verifyNativeReviewSelection(records[replyIndex], expected.selection);
  const output = reply.content.map((part) => text.safeParse(part).data?.text ?? '').join('');
  if (!output.trim() || Buffer.byteLength(output) > NATIVE_REVIEW_OUTPUT_BYTES) refuseNativeReview('BOT_NATIVE_REVIEW_OUTPUT_INVALID');
  return { messageId: reply.id, idleId: ended.id, output };
}
