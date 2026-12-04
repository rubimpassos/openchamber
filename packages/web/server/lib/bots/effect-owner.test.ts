import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createBotEffectRunner } from './effect-owner.js';
import type { BotEffectPersistence } from './effect-owner.js';
import { createBotExecutionStore } from './execution-store.js';
import { assertEffectTransition, botEffectSchema } from './schema.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await fs.mkdtemp('/tmp/opencode/bot-effect-owner-');
  roots.push(root);
  // Only the journal's path contract is needed. There is no item snapshot.
  const journal = createBotExecutionStore({ store: { filePathFor: () => path.join(root, 'native-owner.json') } });
  const parseEffects = (value: unknown) => botEffectSchema.array().parse(value ?? []);
  const persistence: BotEffectPersistence<string> = {
    readEffects: async (ownerKey) => parseEffects((await journal.read('native', ownerKey)).data.effects),
    mutateEffects: async (ownerKey, change) => {
      const committed = await journal.update('native', ownerKey, (entry) => {
        const previous = parseEffects(entry.data.effects);
        const next = parseEffects(change(previous));
        for (const effect of previous) {
          const updated = next.find((candidate) => candidate.key === effect.key);
          if (!updated) throw new Error('Effects cannot disappear');
          assertEffectTransition(effect, updated);
        }
        if (next.some((effect) => !previous.some((old) => old.key === effect.key) && effect.state !== 'prepared')) {
          throw new Error('New effects must be prepared');
        }
        return { ...entry, data: { ...entry.data, effects: next } };
      });
      return parseEffects(committed.data.effects);
    },
    readDescriptor: async (ownerKey, key) => (await journal.read('native', ownerKey)).operations[key],
    writeDescriptor: async (ownerKey, key, request) => {
      await journal.update('native', ownerKey, (entry) => ({ ...entry, operations: { ...entry.operations, [key]: request } }));
    },
  };
  const identity = { ownerKey: 'work-chat', key: 'create', kind: 'session.create' as const,
    authority: { service: 'local' as const, identityId: 'native', revision: 1, target: 'work-chat' } };
  return { persistence, identity };
}

it('recovers a native owner from a lost receipt write using its durable descriptor', async () => {
  const { persistence, identity } = await fixture();
  const failing = createBotEffectRunner({ persistence: {
    ...persistence,
    mutateEffects: (ownerKey, change) => persistence.mutateEffects(ownerKey, (current) => {
      const next = change(current);
      if (next.some((effect) => effect.state === 'succeeded')) throw new Error('Receipt write failed');
      return next;
    }),
  } });
  let executions = 0;
  await expect(failing.run({ ...identity, request: { stage: 'fixing', omitted: undefined },
    execute: async () => {
      // This locked read also proves the executor runs outside the storage lock.
      expect((await persistence.readEffects(identity.ownerKey))?.[0]?.state).toBe('dispatching');
      executions += 1;
      return { id: 'created-session' };
    },
    reconcile: async () => ({ state: 'outcome-unknown' }),
  })).rejects.toThrow('Receipt write failed');
  expect((await persistence.readEffects(identity.ownerKey))?.[0]?.state).toBe('dispatching');

  const restarted = createBotEffectRunner({ persistence });
  await expect(restarted.recover({ ...identity, reconcile: async (request) => {
    expect(request).toEqual({ stage: 'fixing' });
    return { state: 'succeeded', result: { id: 'created-session' } };
  } })).resolves.toEqual({ id: 'created-session' });
  expect(executions).toBe(1);
  expect((await persistence.readEffects('another-chat'))).toEqual([]);
  expect((await persistence.readEffects(identity.ownerKey))?.[0]).toMatchObject({
    key: 'create', state: 'succeeded', receipt: { id: 'created-session' },
  });
});

it('preserves an unknown native outcome unchanged until authoritative reconciliation', async () => {
  const { persistence, identity } = await fixture();
  const runner = createBotEffectRunner({ persistence, now: () => 10 });
  let executions = 0;
  const input = { ...identity, request: { stage: 'fixing' },
    execute: async () => { executions += 1; throw new Error('Response lost'); },
    reconcile: async () => { throw new Error('Read unavailable'); },
  };
  await expect(runner.run(input)).rejects.toMatchObject({ code: 'BOT_DISPATCH_OUTCOME_UNKNOWN', state: 'outcome-unknown' });
  const unknown = await persistence.readEffects(identity.ownerKey);

  await expect(createBotEffectRunner({ persistence, now: () => 20 }).run(input))
    .rejects.toMatchObject({ code: 'BOT_DISPATCH_OUTCOME_UNKNOWN', state: 'outcome-unknown' });

  expect(await persistence.readEffects(identity.ownerKey)).toEqual(unknown);
  expect(executions).toBe(1);
});
