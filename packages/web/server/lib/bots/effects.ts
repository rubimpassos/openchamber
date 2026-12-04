import { createBotEffectRunner } from './effect-owner.js';
import type { BotEffectOperation, BotEffectPersistence } from './effect-owner.js';
import type { BotOwner } from './schema.js';
import type { createBotStore } from './store.js';
import type { createBotExecutionStore } from './execution-store.js';

export { botInputDigest } from './effect-owner.js';
export type { BotEffectOutcome } from './effect-owner.js';

type ItemEffectOwner = { readonly projectId: string; readonly itemId: string };
type EffectsOptions = {
  readonly store: Pick<ReturnType<typeof createBotStore>, 'read' | 'update'>;
  readonly journal: Pick<ReturnType<typeof createBotExecutionStore>, 'read' | 'update'>;
  readonly now?: () => number;
  readonly owner?: BotOwner;
};

export const createBotEffects = ({ store, journal, now, owner }: EffectsOptions) => {
  const persistence: BotEffectPersistence<ItemEffectOwner> = {
    readEffects: async ({ projectId, itemId }) => (await store.read(projectId)).items.find((item) => item.id === itemId)?.effects,
    mutateEffects: async ({ projectId, itemId }, change) => {
      const committed = await store.update(projectId, (snapshot) => ({ snapshot: { ...snapshot,
        items: snapshot.items.map((item) => item.id === itemId ? { ...item, effects: [...change(item.effects)] } : item),
      } }));
      const item = committed.items.find((entry) => entry.id === itemId);
      if (!item) throw new Error('Bot item no longer exists');
      return item.effects;
    },
    readDescriptor: async ({ projectId, itemId }, key) => (await journal.read(projectId, itemId)).operations[key],
    writeDescriptor: async ({ projectId, itemId }, key, request) => {
      await journal.update(projectId, itemId, (entry) => ({ ...entry, operations: { ...entry.operations, [key]: request } }));
    },
  };
  const runner = createBotEffectRunner({ persistence, now, owner });
  const run = ({ projectId, itemId, ...effect }: ItemEffectOwner & BotEffectOperation) =>
    runner.run({ ...effect, ownerKey: { projectId, itemId } });
  const recover = ({ projectId, itemId, ...effect }: ItemEffectOwner & Omit<Parameters<typeof runner.recover>[0], 'ownerKey'>) =>
    runner.recover({ ...effect, ownerKey: { projectId, itemId } });
  return { run, recover };
};
