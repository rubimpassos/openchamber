import { z } from 'zod';
import { BOT_TOOL_ACTIONS } from '../bots/tool.js';
import { BOT_SETUP_TOOL } from '../bots/setup-contract.js';
import { asNonEmptyString } from '../shared/guards.js';
import type { ControlOptions } from '../openchamber-control/service.js';
import type { AgentToolDependencies, AgentToolPayload, ResultFields } from './runtime.js';

export async function executeBotTool(
  payload: AgentToolPayload,
  options: ControlOptions,
  { executeBotAction, executeBotSetupAction }: {
    readonly executeBotAction: AgentToolDependencies['executeBotAction'];
    readonly executeBotSetupAction: AgentToolDependencies['executeBotSetupAction'];
  },
): Promise<ResultFields> {
  if (payload.tool === BOT_SETUP_TOOL) {
    const sessionId = asNonEmptyString(payload.sessionID);
    const callId = asNonEmptyString(payload.callID);
    try {
      if (!sessionId || !callId || !executeBotSetupAction) throw new Error('Bot setup requires an ordinary session on a supported host.');
      return { ok: true, action: payload.input?.action,
        data: await executeBotSetupAction({ sessionId, callId, input: payload.input }) };
    } catch (error) {
      return { ok: false, action: payload.input?.action,
        error: { message: error instanceof Error ? error.message : 'Bot setup failed', kind: 'usage' } };
    }
  }
  const { action: rawAction, ...input } = payload.input ?? {};
  const action = asNonEmptyString(rawAction);
  const sessionId = asNonEmptyString(payload.sessionID);
  if (!sessionId || !action || !BOT_TOOL_ACTIONS.some((entry) => entry.action === action)) {
    return { ok: false, action, error: { message: 'An authenticated bot session and supported action are required', kind: 'usage' } };
  }
  try {
    if (!(executeBotAction instanceof Function)) throw new Error('Bot runtime is unavailable');
    const callId = asNonEmptyString(payload.callID);
    let request: Parameters<NonNullable<AgentToolDependencies['executeBotAction']>>[0] = {
      sessionId, action, input: z.json().parse(input),
    };
    if (callId) request = { ...request, callId };
    return { ok: true, action, data: await executeBotAction(request, options) };
  } catch (error) {
    return { ok: false, action, error: { message: error instanceof Error ? error.message : 'Bot operation failed', kind: 'runtime' } };
  }
}
