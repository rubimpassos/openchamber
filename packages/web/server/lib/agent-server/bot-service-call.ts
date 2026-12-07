import { z } from 'zod';
import { readBoundedBody } from './agent-upstream.js';
import { checkedBotServiceReply, parseBotServiceInput } from './bot-service-codec.js';
import { BOT_SERVICE_BYTES, BOT_SERVICE_INPUT_BYTES, BOT_SERVICE_ROUTE, BOT_SERVICE_TIMEOUT_MS,
  botBoundaryError, botReplySchema, botRequestAssociation } from './bot-service-contract.js';
import type { BotServiceOperation, BotServiceReply } from './bot-service-contract.js';
import type { BotUpstream, CallOptions } from './bot-services.types.js';

const errorReply = z.object({ code: z.string().regex(/^(?:BOT_[A-Z0-9_]+|SOURCE_CONTROL_[A-Z0-9_]+|agent_[a-z0-9_]+|enterprise_mode)$/).max(200),
  state: z.enum(['needs-you', 'outcome-unknown', 'failed', 'refused']).optional() });
const errorCode = z.object({ code: z.unknown().optional() });

export function createBotServiceCall(upstream: BotUpstream) {
  return async <Operation extends BotServiceOperation, Value>(operation: Operation, value: Value, { signal }: CallOptions = {}): Promise<BotServiceReply<Operation>> => {
    const captured = parseBotServiceInput(operation, value);
    const association = botRequestAssociation(operation, captured);
    const body = JSON.stringify(captured);
    if (Buffer.byteLength(body) > BOT_SERVICE_INPUT_BYTES) throw botBoundaryError('BOT_EXECUTION_REQUEST_TOO_LARGE', 400, 'failed');
    try {
      const response = await upstream.request({ path: `${BOT_SERVICE_ROUTE}/${operation}`, method: 'POST', body, signal,
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        timeoutMs: ['proof', 'native-checkout-create', 'native-checkout-resolve', 'native-checkout-inspect', 'native-checkout-adopt-isolated',
          'worktree-create', 'worktree-inspect', 'worktree-adopt-isolated', 'worktree-accept-published',
          'worktree-remove', 'service-execute', 'pull-failed-checks'].includes(operation) ? 600_000 : BOT_SERVICE_TIMEOUT_MS });
      let raw: unknown;
      try { raw = JSON.parse(await readBoundedBody(response, BOT_SERVICE_BYTES)); }
      catch (error) { throw botBoundaryError(errorCode.safeParse(error).data?.code === 'agent_response_too_large' ? 'BOT_EXECUTION_RESPONSE_TOO_LARGE' : 'BOT_EXECUTION_INVALID_RESPONSE'); }
      if (response.statusCode !== 200) {
        const failure = errorReply.safeParse(raw);
        throw botBoundaryError(failure.success ? failure.data.code : 'BOT_EXECUTION_FAILED',
          response.statusCode >= 400 && response.statusCode <= 599 ? response.statusCode : 502, failure.success ? failure.data.state : undefined);
      }
      const reply = botReplySchema(operation).safeParse(raw);
      if (!reply.success || JSON.stringify(reply.data.association) !== JSON.stringify(association)) throw botBoundaryError('BOT_EXECUTION_INVALID_RESPONSE');
      return checkedBotServiceReply(operation, captured, reply.data.result);
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (errorReply.safeParse(error).success) throw error;
      throw botBoundaryError('BOT_EXECUTION_FAILED');
    }
  };
}
