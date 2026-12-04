import express from 'express';
import { z } from 'zod';
import { botSetupFailure } from './setup-contract.js';
import type { createBotSetupAgent } from './setup-agent.js';
import type { createBotSetupOwner } from './setup-owner.js';
import type { Request, RequestHandler, Router } from '../shared/http-contracts.js';

const statusSchema = z.number().int().min(400).max(599);
const failureSchema = z.object({ code: z.string(), statusCode: statusSchema.optional(), status: statusSchema.optional() });
const reviewInput = z.object({ proposalId: z.string().uuid(), sessionId: z.string().min(1).max(512), callId: z.string().min(1).max(512) }).strict();
const commitInput = z.object({ reviewId: z.string().uuid() }).strict();
const handle = <Result>(action: (req: Request) => Promise<Result>): RequestHandler => async (req, res) => {
  try { return res.set('Cache-Control', 'no-store').json(await action(req)); }
  catch (error) {
    const failure = failureSchema.safeParse(error);
    const status = error instanceof z.ZodError ? 400 : failure.success ? failure.data.statusCode ?? failure.data.status ?? 500 : 500;
    return res.status(status).json({ code: failure.success ? failure.data.code : status === 400 ? 'BOT_SETUP_INVALID_REQUEST' : 'BOT_SETUP_UNAVAILABLE' });
  }
};

export function registerBotSetupOwnerRoutes(app: Router, options: {
  readonly owner: ReturnType<typeof createBotSetupOwner>;
  readonly isAgentRequest: (req: Request) => boolean;
}) {
  const userOnly = (req: Request) => {
    if (options.isAgentRequest(req)) throw botSetupFailure('BOT_SETUP_USER_APPROVAL_REQUIRED', 403);
  };
  app.post('/api/bots/setup/review', express.json({ limit: '4kb' }), handle(async (req) => {
    userOnly(req);
    return options.owner.review(reviewInput.parse(req.body));
  }));
  app.post('/api/bots/setup/create', express.json({ limit: '4kb' }), handle(async (req) => {
    userOnly(req);
    return options.owner.commit(commitInput.parse(req.body).reviewId);
  }));
}

export function registerBotSetupAgentRoutes(app: Router, agent: ReturnType<typeof createBotSetupAgent>) {
  app.get('/api/openchamber/bot-setup-agent/proposals/:id', handle((req) => agent.read(z.string().uuid().parse(req.params.id))));
}
