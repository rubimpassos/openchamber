import express from 'express';
import { z } from 'zod';
import type { Router } from '../shared/http-contracts.js';
import {
  BOT_ARTIFACT_SPACE_ROUTE, BOT_ARTIFACT_INPUT_BYTES, BOT_ARTIFACT_REPLY_BYTES, BOT_ARTIFACT_TIMEOUT_MS,
} from '../agent-server/bot-artifact-service-contract.js';
import { serializeArtifactReply } from '../agent-server/bot-artifact-services.js';
import { AgentUpstreamError, readBoundedBody } from '../agent-server/agent-upstream.js';
import { BotArtifactError } from './artifacts-contract.js';
import { BotSpaceHttpError } from './isolated-transport.js';
import type { IsolatedSpacesHost } from './isolated-stages.types.js';
import {
  createNativeArtifactTransport, nativeArtifactTransportScopeSchema,
} from './native-artifacts-transport.js';
import type { createNativeArtifactDataService, NativeArtifactTransportScope } from './native-artifacts-transport.js';
import { nativeArtifactRenderSchema } from './native-artifacts-contract.js';
import { assertNativeArtifactCurrent, withNativeArtifactCurrent } from './native-artifacts.js';
import type { NativeArtifactAdmission } from './native-artifacts.js';

export const NATIVE_ARTIFACT_SPACE_ROUTE = `${BOT_ARTIFACT_SPACE_ROUTE}/native`;
const operationSchema = z.enum(['pull', 'chunk']);

export function registerNativeArtifactSpaceRoutes(app: Router, options: {
  readonly service: ReturnType<typeof createNativeArtifactDataService>;
  readonly isInsideSpace: () => boolean;
}) {
  app.post(`${NATIVE_ARTIFACT_SPACE_ROUTE}/:operation`, (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!options.isInsideSpace()) return res.status(403).json({ code: 'BOT_ARTIFACT_EXECUTOR_REQUIRED' });
    if (new URL(req.originalUrl, 'http://local').search) return res.status(400).json({ code: 'BOT_ARTIFACT_QUERY_INVALID' });
    express.json({ limit: BOT_ARTIFACT_INPUT_BYTES })(req, res,
      (error) => error ? res.status(400).json({ code: 'BOT_ARTIFACT_INPUT_INVALID' }) : next());
  }, async (req, res) => {
    const controller = new AbortController();
    const disconnected = () => { if (!res.writableEnded) controller.abort(); };
    req.once('aborted', disconnected);
    res.once('close', disconnected);
    try {
      const operation = operationSchema.parse(req.params.operation);
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(BOT_ARTIFACT_TIMEOUT_MS)]);
      const result = await options.service.request(operation, JSON.stringify(req.body ?? null), signal);
      signal.throwIfAborted();
      return res.type('json').send(serializeArtifactReply(result));
    } catch (error) {
      return res.status(error instanceof BotArtifactError ? error.status : error instanceof z.ZodError ? 400 : 500)
        .json({ code: error instanceof BotArtifactError ? error.code : 'BOT_ARTIFACT_SERVICE_FAILED' });
    } finally {
      req.removeListener('aborted', disconnected);
      res.removeListener('close', disconnected);
    }
  });
}

export function createNativeArtifactSpaceTransport(options: {
  readonly host: Pick<IsolatedSpacesHost, 'dispatcher'>;
  readonly scope: NativeArtifactTransportScope;
  readonly admission: NativeArtifactAdmission;
}): ReturnType<typeof createNativeArtifactTransport> {
  const scope = nativeArtifactTransportScopeSchema.parse(options.scope);
  const transport = createNativeArtifactTransport({ request: async (operation, body, signal) => {
    if (Buffer.byteLength(body) > BOT_ARTIFACT_INPUT_BYTES) throw new BotArtifactError('BOT_ARTIFACT_INPUT_INVALID', 400);
    const response = await options.host.dispatcher.requestInside(scope.binding.spaceId, {
      method: 'POST', path: `${NATIVE_ARTIFACT_SPACE_ROUTE}/${operation}`,
      headers: { 'content-type': 'application/json', accept: 'application/json' }, body, signal, timeoutMs: BOT_ARTIFACT_TIMEOUT_MS,
    });
    const abort = () => { response.destroy(); };
    signal.addEventListener('abort', abort, { once: true });
    try {
      signal.throwIfAborted();
      const text = await readBoundedBody(response, BOT_ARTIFACT_REPLY_BYTES);
      signal.throwIfAborted();
      if (!response.complete) throw new BotArtifactError('BOT_ARTIFACT_TRANSFER_FAILED', 502);
      if (response.statusCode !== 200) {
        throw new BotSpaceHttpError(new Response(text, { status: response.statusCode, headers: { 'content-type': 'application/json' } }));
      }
      return z.json().parse(JSON.parse(text));
    } catch (error) {
      if (error instanceof AgentUpstreamError && error.code === 'agent_response_too_large') {
        throw new BotArtifactError('BOT_ARTIFACT_RESPONSE_TOO_LARGE', 413);
      }
      throw error;
    } finally {
      signal.removeEventListener('abort', abort);
      response.destroy();
    }
  } });
  const assertCurrent = async (input: NativeArtifactTransportScope, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    const requested = nativeArtifactTransportScopeSchema.parse({ binding: input.binding, origin: input.origin });
    if (JSON.stringify(requested) !== JSON.stringify(scope)) throw new BotArtifactError('BOT_ARTIFACT_BINDING_MISMATCH', 403);
    const verified = nativeArtifactRenderSchema.parse(await options.admission.readVerifiedRender(scope.origin));
    if (JSON.stringify(verified.binding) !== JSON.stringify(scope.binding) || JSON.stringify(verified.origin) !== JSON.stringify(scope.origin)) {
      throw new BotArtifactError('BOT_NATIVE_ARTIFACT_SOURCE_MISMATCH', 403);
    }
    await withNativeArtifactCurrent(options.admission, scope.origin.sessionId, async (current) => {
      assertNativeArtifactCurrent(scope.binding, verified.requirement, current);
    });
    signal?.throwIfAborted();
  };
  return {
    pull: async (input, signal) => { await assertCurrent(input, signal); return transport.pull(input, signal); },
    chunk: async (input, signal) => { await assertCurrent(input, signal); return transport.chunk(input, signal); },
  };
}
