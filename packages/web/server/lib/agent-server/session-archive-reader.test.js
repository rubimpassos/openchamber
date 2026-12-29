import { describe, expect, it } from 'vitest';

import { createAgentSessionArchiveReader } from './session-archive-reader.js';

const reader = (answer) => createAgentSessionArchiveReader({ buildUrl: (route) => `http://agent.test${route}`, fetch: async (url) => answer(url) });

describe('whether a session of the agent is archived', () => {
  it('reads it from the session the agent answers', async () => {
    const isArchived = reader((url) => Response.json({ data: { time: { created: 1, ...(url.endsWith('/api/session/ses_old') && { archived: 2 }) } } }));
    await expect(isArchived('ses_old')).resolves.toBe(true);
    await expect(isArchived('ses_live')).resolves.toBe(false);
  });

  it('takes a session that is gone as not archived, so its results can be dropped', async () => {
    await expect(reader(() => Response.json({}, { status: 404 }))('ses_gone')).resolves.toBe(false);
  });

  it('rejects while the agent cannot say', async () => {
    await expect(reader(() => { throw new Error('agent_unreachable'); })('ses_a')).rejects.toThrow('agent_unreachable');
    await expect(reader(() => Response.json({}, { status: 503 }))('ses_a')).rejects.toThrow('503');
    await expect(reader(() => Response.json({ error: 'no' }))('ses_a')).rejects.toThrow();
  });
});
