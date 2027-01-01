import type { ToolPart } from '@/lib/opencode/model';
import { dispatchInput, scriptCalls, type ScriptCall } from '@/lib/opencode/script-calls';

const callsOf = (part: ToolPart): ScriptCall[] => {
  if (part.state.status !== 'completed') return [];
  if (part.tool === 'execute') return scriptCalls(part.state.metadata).filter((call) => call.status === 'completed' && call.outcome !== false);
  return [{ index: 0, tool: part.tool, input: part.state.input }];
};

export const sentPrompts = (parts: readonly ToolPart[]): ReadonlyMap<string, readonly string[]> => {
  const sent = new Map<string, string[]>();
  for (const call of parts.flatMap(callsOf)) {
    const dispatched = dispatchInput(call);
    if (dispatched?.action !== 'session.send' || !dispatched.id || !dispatched.prompt?.trim()) continue;
    sent.set(dispatched.id, [...(sent.get(dispatched.id) ?? []), dispatched.prompt.trim()]);
  }
  return sent;
};
