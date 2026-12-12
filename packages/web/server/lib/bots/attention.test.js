import { describe, expect, it, vi } from 'vitest';
import { createBotAttention } from './attention.js';
import { createBotItem } from './schema.js';
import { runAttentionDriver } from './attention-driver.mjs';

const pendingItem = () => ({
  ...createBotItem({ botId: 'bot', source: { kind: 'manual', id: 'source' }, title: 'Title' }),
  state: 'needs-you', wait: { reason: 'Approval needed', since: 1, channel: 'ui', people: [] },
});

describe('bot attention', () => {
  it('retains sessionless attention in the item store through alerts, restart and progress', async () => {
    expect(await runAttentionDriver()).toEqual({ alerts: 3, target: { type: 'bots', projectId: 'project', itemId: 'item' } });
  });

  it('rejects invalid authority without notifying', async () => {
    const notify = vi.fn();
    const attention = createBotAttention({ notify });
    await expect(attention.sync({ projectId: 'project', item: null })).rejects.toThrow();
    expect(notify).not.toHaveBeenCalled();
  });

  it('retries failed delivery without suppressing the pending item alert', async () => {
    const notify = vi.fn().mockRejectedValueOnce(new Error('delivery failed')).mockResolvedValue(undefined);
    const attention = createBotAttention({ notify });
    const input = { projectId: 'project', item: pendingItem() };
    await expect(attention.sync(input)).rejects.toThrow('delivery failed');
    await attention.sync(input);
    await attention.sync(input);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it('keeps project identities independent and alerts again after progress', async () => {
    const notify = vi.fn();
    const attention = createBotAttention({ notify });
    const item = pendingItem();
    await attention.sync({ projectId: 'first', item });
    await attention.sync({ projectId: 'second', item });
    await attention.sync({ projectId: 'first', item: { ...item, state: 'fixing' } });
    await attention.sync({ projectId: 'first', item });
    expect(notify).toHaveBeenCalledTimes(3);
    expect(notify.mock.calls.map(([alert]) => alert.action.projectId)).toEqual(['first', 'second', 'first']);
  });
});
