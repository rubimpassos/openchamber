import http from 'node:http';
import express from 'express';
import { afterEach, expect, it, vi } from 'vitest';
import { createAgentUpstream } from './agent-upstream.js';
import { generateAgentText } from './text-generation.js';
import { createTranscriptCorrector } from '../dictation/transcript-correction.js';
import { registerSmallModelRoutes } from '../small-model/routes.js';

const cleanup = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

const correctorOver = async (generateSmallModelText) => {
  const agent = express();
  agent.use(express.json());
  agent.post('/auth/session', (_req, res) => res.setHeader('set-cookie', 'oc_ui_session=agent; Max-Age=3600').json({}));
  registerSmallModelRoutes(agent, { getSmallModelService: async () => ({ generateSmallModelText }) });
  const server = http.createServer(agent);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const upstream = createAgentUpstream({ url: `http://127.0.0.1:${server.address().port}`, token: 'disposable-test' });
  cleanup.push(() => upstream.close());
  return createTranscriptCorrector({ generate: (input) => generateAgentText(upstream.fetch, input) });
};

it('corrects owner dictation with the agent Small Model and never lets it cut the text', async () => {
  const generate = vi.fn(async () => ({ text: 'Abre o pull request.', providerID: 'p', modelID: 'm', source: 'override' }));
  const correct = await correctorOver(generate);
  expect(await correct('abre o pou request', { language: 'pt' })).toBe('Abre o pull request.');
  expect(generate.mock.calls[0][0]).toMatchObject({ prompt: expect.stringContaining('abre o pou request'), system: expect.any(String), onOverflow: 'error', timeoutMs: 10_000 });
});

it('keeps the dictated text when the agent has no Small Model', async () => {
  const correct = await correctorOver(async () => { throw Object.assign(new Error('No small model is available'), { statusCode: 404 }); });
  expect(await correct('abre o pou request')).toBe('abre o pou request');
});
