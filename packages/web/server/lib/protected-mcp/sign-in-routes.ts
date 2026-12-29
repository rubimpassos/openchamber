import { z } from 'zod';
import { requestOrigin } from '../shared/oauth-callback.js';
import { renderOauthCallbackPage } from '../shared/oauth-callback-page.js';
import type { Application, RequestHandler, Response } from '../shared/http-contracts.js';
import type { AdminAnswerFor, AdminRequest, AdminResult } from './service-client.js';

type SignInRouteOptions = {
  readonly supported: RequestHandler;
  readonly jsonBody: RequestHandler;
  readonly admin: <Frame extends AdminRequest>(frame: Frame, timeoutMs?: number) => Promise<AdminResult<AdminAnswerFor<Frame>>>;
  readonly ask: <Frame extends AdminRequest>(res: Response, frame: Frame, timeoutMs?: number) => Promise<AdminAnswerFor<Frame> | null>;
};

const revisionSchema = z.object({ expectedRevision: z.number().int().safe() });
const callbackSchema = z.object({ state: z.string().max(4096), code: z.string().max(4096).optional(), error: z.string().max(4096).optional() });
const publicCallbackSchema = callbackSchema.extend({ state: z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/) });
const OAUTH_START_TIMEOUT_MS = 80_000;
const OAUTH_COMPLETE_TIMEOUT_MS = 20_000;
const AWS_SSO_START_TIMEOUT_MS = 35_000;
const AWS_SSO_ATTEMPT_TIMEOUT_MS = 20_000;
const addressSchema = z.object({ address: z.string().max(4096).url() });
const callbackOutcomes = {
  authorized: [200, 'Signed in'],
  oauth_denied: [400, 'The sign-in was cancelled.'],
  oauth_state_invalid: [400, 'This sign-in link has expired or was already used. Start the sign-in again in OpenChamber.'],
  oauth_connection_changed: [409, 'The server changed during the sign-in. Start the sign-in again in OpenChamber.'],
  oauth_exchange_failed: [502, 'The sign-in server did not accept the code. Start the sign-in again in OpenChamber.'],
} as const;
const badRequest = (res: Response, code: string, error: string) => res.status(400).json({ code, error });

export function registerProtectedMcpSignInRoutes(app: Application, { supported, jsonBody, admin, ask }: SignInRouteOptions) {
  let callbacksInFlight = 0;
  app.post<unknown, { id: string }>('/api/protected-mcp/connections/:id/aws-sso', supported, jsonBody, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const body = revisionSchema.safeParse(req.body);
    if (!body.success) return badRequest(res, 'invalid_request', 'expectedRevision is required');
    const answer = await ask(res, { type: 'aws-sso-start', id: req.params.id, ...body.data }, AWS_SSO_START_TIMEOUT_MS);
    if (answer) { const { type: _type, ...started } = answer; res.json(started); }
  });
  app.get<unknown, { attempt: string }>('/api/protected-mcp/aws-sso/attempts/:attempt', supported, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const answer = await ask(res, { type: 'aws-sso-attempt', attempt: req.params.attempt }, AWS_SSO_ATTEMPT_TIMEOUT_MS);
    if (answer) { const { type: _type, ...attempt } = answer; res.json(attempt); }
  });
  app.post<unknown, { id: string }>('/api/protected-mcp/connections/:id/oauth', supported, jsonBody, async (req, res) => {
    const body = revisionSchema.safeParse(req.body);
    if (!body.success) return badRequest(res, 'invalid_request', 'expectedRevision is required');
    const origin = requestOrigin(req);
    if (!origin) return badRequest(res, 'origin_unknown', 'The request origin is unknown');
    const answer = await ask(res, { type: 'oauth-start', id: req.params.id, ...body.data, redirectUri: `${origin}/api/protected-mcp/oauth/callback` }, OAUTH_START_TIMEOUT_MS);
    if (answer) res.json({ attempt: answer.attempt, authorizationUrl: answer.authorizationUrl });
  });
  app.get<unknown, { attempt: string }>('/api/protected-mcp/oauth/attempts/:attempt', supported, async (req, res) => {
    const answer = await ask(res, { type: 'oauth-attempt', attempt: req.params.attempt });
    if (answer) { const { type: _type, ...attempt } = answer; res.json(attempt); }
  });
  app.post('/api/protected-mcp/oauth/complete', supported, jsonBody, async (req, res) => {
    const body = addressSchema.safeParse(req.body);
    if (!body.success) return badRequest(res, 'invalid_request', 'A final sign-in address is required');
    const url = new URL(body.data.address);
    const fields = callbackSchema.safeParse(Object.fromEntries(url.searchParams));
    if (!fields.success) return badRequest(res, 'invalid_request', 'The sign-in address is invalid');
    const answer = await ask(res, { type: 'oauth-complete', ...fields.data }, OAUTH_COMPLETE_TIMEOUT_MS);
    if (answer) res.json({ outcome: answer.outcome, name: answer.name });
  });
  app.get('/api/protected-mcp/oauth/callback', supported, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const fields = publicCallbackSchema.safeParse(req.query);
    type Completed = AdminAnswerFor<{ type: 'oauth-complete'; state: string }>;
    let outcome: Completed['outcome'] | null = 'oauth_state_invalid';
    let name: Completed['name'] = null;
    if (fields.success) {
      if (callbacksInFlight >= 4) outcome = null;
      else {
        callbacksInFlight += 1;
        try {
          const result = await admin({ type: 'oauth-complete', ...fields.data }, OAUTH_COMPLETE_TIMEOUT_MS);
          outcome = result.ok ? result.answer.outcome : null;
          name = result.ok ? result.answer.name : null;
        }
        finally { callbacksInFlight -= 1; }
      }
    }
    const [status, text] = outcome ? callbackOutcomes[outcome] : [503, 'The protected MCP service is not answering.'];
    const message = outcome === 'authorized' ? `Signed in to ${name}. You can close this tab and return to OpenChamber.` : text;
    return res.status(status).type('html').send(renderOauthCallbackPage({ title: status === 200 ? 'Signed in' : 'Could not sign in', message }));
  });
}
