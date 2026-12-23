import { expect, it } from 'vitest';

import { CONVERSATION_ONLY_REWIND_CAPABILITY, openCodeServerCapabilityState } from '../opencode/server-capabilities.js';
import { createAgentRewindSupportReader } from './rewind-support.js';

const running = { openCodeRunning: true };
const stateFor = (json) => openCodeServerCapabilityState(running, createAgentRewindSupportReader({ json }));
const agent = (capabilities, pendingCapabilities = []) => async (path) => {
  expect(path).toBe('/api/version');
  return { status: 'ok', compatibility: { apiVersion: 1, capabilities: ['api.health.v1', ...capabilities], pendingCapabilities } };
};

it('repeats the rewind answer of the agent that runs OpenCode', async () => {
  expect(await stateFor(agent([CONVERSATION_ONLY_REWIND_CAPABILITY]))).toEqual({ capabilities: [CONVERSATION_ONLY_REWIND_CAPABILITY], pendingCapabilities: [] });
  expect(await stateFor(agent([]))).toEqual({ capabilities: [], pendingCapabilities: [] });
  expect(await stateFor(agent([], [CONVERSATION_ONLY_REWIND_CAPABILITY]))).toEqual({ capabilities: [], pendingCapabilities: [CONVERSATION_ONLY_REWIND_CAPABILITY] });
});

it('stays pending while the agent does not answer', async () => {
  expect(await stateFor(async () => { throw new Error('agent_unreachable'); })).toEqual({ capabilities: [], pendingCapabilities: [CONVERSATION_ONLY_REWIND_CAPABILITY] });
});
