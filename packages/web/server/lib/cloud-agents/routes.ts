import express from 'express';

import type { Application, RequestHandler } from '../shared/http-contracts.js';
import { CloudAgentError } from './contracts.js';
import type { CloudAgents } from './runtime.js';

type Change = Parameters<CloudAgents['change']>[0];

const answering = (work: (body: Change) => Promise<object>): RequestHandler<Change> => async (req, res) => {
  try {
    res.json(await work(req.body));
  } catch (error) {
    if (!(error instanceof CloudAgentError)) throw error;
    res.status(error.status).json({ error: error.message, code: error.code });
  }
};

export function registerCloudAgentsRoutes(app: Application, cloudAgents: CloudAgents) {
  app.get('/api/cloud-agents', answering(() => cloudAgents.settings()));
  app.get('/api/cloud-agents/projects', answering(async () => ({ projects: await cloudAgents.projects() })));
  app.put('/api/cloud-agents', express.json({ limit: '16kb' }), answering((body) => cloudAgents.change(body)));
  app.post('/api/cloud-agents/environments', answering(() => cloudAgents.rereadEnvironments()));
}
