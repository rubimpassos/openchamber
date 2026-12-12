import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createBotStore } from './store.js';
import { createBotAttention } from './attention.js';
import { createBotItem } from './schema.js';

export async function runAttentionDriver() {
  const dataDir = await fs.mkdtemp('/tmp/opencode/bot-attention-');
  try {
    const store = createBotStore({ projectsDirPath: path.join(dataDir, 'projects') });
    const alerts = [];
    const attention = createBotAttention({ notify: async (payload) => alerts.push(payload) });
    const base = createBotItem({ id: 'item', botId: 'bot', title: 'Review change', source: { kind: 'manual', id: 'source' }, now: 1 });
    await store.update('project', (snapshot) => ({ snapshot: { ...snapshot, items: [base] } }));
    const save = async (change) => {
      const snapshot = await store.update('project', (current) => ({ snapshot: { ...current, items: current.items.map(change) } }));
      return snapshot.items[0];
    };
    await save((current) => ({ ...current, state: 'investigating' }));
    let item = await save((current) => ({ ...current, state: 'waiting-answer', wait: { reason: 'Which approach?', since: 1, channel: 'ui', people: [] } }));
    await attention.sync({ projectId: 'project', item });
    await attention.sync({ projectId: 'project', item });
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].sessionId, null);
    assert.deepEqual(alerts[0].action, { type: 'bots', projectId: 'project', itemId: 'item' });
    item = await save((current) => ({ ...current, state: 'needs-you', wait: { ...current.wait, reason: 'Approval needed' } }));
    await attention.sync({ projectId: 'project', item });
    await attention.sync({ projectId: 'project', item });
    assert.equal(alerts.length, 2);
    await attention.sync({ projectId: 'project', item, critical: true });
    assert.equal(alerts.length, 3);
    // Notification delivery has no authority over pending items, including after restart.
    const restored = createBotStore({ projectsDirPath: path.join(dataDir, 'projects') });
    const pending = (await restored.read('project')).items[0];
    assert.equal(pending.state, 'needs-you');
    assert.equal(pending.wait.reason, 'Approval needed');
    assert.deepEqual(pending.sessions, {});
    item = await save((current) => {
      const { wait, ...rest } = current;
      return { ...rest, state: 'fixing' };
    });
    await attention.sync({ projectId: 'project', item });
    assert.equal(alerts.length, 3);
    assert.equal((await restored.read('project')).items[0].state, 'fixing');
    return { alerts: alerts.length, target: alerts[0].action };
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  console.log(JSON.stringify(await runAttentionDriver()));
}
