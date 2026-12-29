import { describe, expect, it } from 'vitest';

import { bridgePermission } from './bridge-permissions.js';

const post = (path, action, input = {}) => bridgePermission({ method: 'POST', path, body: JSON.stringify({ action, input }) });
const get = (path) => bridgePermission({ method: 'GET', path, body: null });

describe('what an agent behind a front door may ask of another machine', () => {
  it('starts, reads and steers sessions on a machine whose agents switch is on', () => {
    for (const action of ['session.create', 'session.send', 'session.archive', 'models.search']) expect(post('/api/openchamber/control', action)).toBe('agents');
    for (const action of ['projects.list', 'schedule.create', 'session.link']) expect(post('/api/openchamber/node/agent-action', action)).toBe('agents');
    expect(post('/api/openchamber/node/workflow-agent', 'workflow-agent.start')).toBe('agents');
    expect(post('/api/openchamber/node/workflow-agent', 'node.squad.v1', { action: 'workflow-agent.start' })).toBe('agents');
    expect(get('/api/openchamber/node/status')).toBe('agents');
    expect(get('/api/openchamber/node/projects')).toBe('agents');
  });

  it('finishes work already there after the switch is turned off', () => {
    expect(get('/api/openchamber/node/outbox')).toBe('known');
    expect(get('/api/openchamber/node/outbox?after=msg_1')).toBe('known');
    expect(post('/api/openchamber/node/outbox/ack', undefined)).toBe('known');
    expect(post('/api/openchamber/node/workflow-agent', 'workflow-agent.interrupt')).toBe('known');
  });

  it('refuses everything else the hub token would open', () => {
    for (const path of ['/api/session', '/api/fs/read?path=/etc/passwd', '/api/openchamber/nodes', '/api/openchamber/node/status/../../nodes', '/api/openchamber/node/outbox?after=1&x=2', '/api/openchamber/node/outbox/../secret']) expect(get(path)).toBe(null);
    for (const path of ['/api/session', '/api/openchamber/node/slots', '/api/openchamber/node/secret', '/api/openchamber/node/session-move/v3', '/api/openchamber/control/']) expect(post(path, 'session.create')).toBe(null);
    for (const action of ['secret.list', 'secret.run', 'terminal.read', 'session.link', '']) expect(post('/api/openchamber/control', action)).toBe(null);
    expect(post('/api/openchamber/node/agent-action', 'session.create')).toBe(null);
    expect(post('/api/openchamber/node/workflow-agent', 'workflow-agent.other')).toBe(null);
    expect(bridgePermission({ method: 'POST', path: '/api/openchamber/control', body: 'not json' })).toBe(null);
  });
});
