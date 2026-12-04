import express from 'express';
import { z } from 'zod';
import { registerRenderPageAnswerRoute } from '../openchamber-control/routes.js';
import { readPageAnswer, type ReadPageAnswerResult } from '../openchamber-control/render-page.js';
import { OpenChamberControlError } from '../openchamber-control/error.js';
import { AgentUpstreamError, type AgentUpstream } from './agent-upstream.js';

export type AnswerPlacedPage = (answer: ReadPageAnswerResult) => Promise<{ readonly answered: boolean } | null>;
const replySchema = z.object({ answered: z.boolean() });
const errorSchema = z.object({ error: z.string() });
const route = '/api/openchamber/render/answer';

export function createFrontDoorPageAnswers(upstream: AgentUpstream, answerPlacedPage: AnswerPlacedPage) {
  const router = express.Router();
  registerRenderPageAnswerRoute(router, async (input) => {
    const placed = await answerPlacedPage(readPageAnswer(input));
    if (placed !== null) return placed;
    let response;
    try {
      response = await upstream.fetch(upstream.buildUrl(route), {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
      });
    } catch (error) {
      if (!(error instanceof AgentUpstreamError)) throw error;
      throw new OpenChamberControlError(error.code, error.code === 'agent_session_expired' ? 503 : 502);
    }
    const reply: unknown = await response.json();
    if (!response.ok) throw new OpenChamberControlError(errorSchema.parse(reply).error, response.status);
    return replySchema.parse(reply);
  });
  return router;
}
