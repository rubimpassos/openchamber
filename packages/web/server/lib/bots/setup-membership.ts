import type { createBotStore } from './store.js';

type MembershipOptions = {
  readonly store: Pick<ReturnType<typeof createBotStore>, 'read' | 'readArchive'>;
  readonly listProjects: () => Promise<readonly { readonly id: string }[]>;
  readonly mainBotFor: (sessionId: string) => Promise<string | null | undefined>;
};

export function createBotSetupMembership({ store, listProjects, mainBotFor }: MembershipOptions) {
  return async (sessionId: string) => {
    if (await mainBotFor(sessionId)) return true;
    for (const project of await listProjects()) {
      const items = [...(await store.read(project.id)).items, ...await store.readArchive(project.id)];
      if (items.some((item) => item.conversation?.sessionId === sessionId
        || Object.values(item.sessions).includes(sessionId)
        || item.effects.some((effect) => effect.kind === 'session.create' && effect.state === 'succeeded' && effect.receipt.sessionId === sessionId))) return true;
    }
    return false;
  };
}
