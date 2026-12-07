import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test';

import type { MessagePage } from '@/lib/opencode/client';
import { projectInboxMessage } from '@/lib/opencode/projection';
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from '@/lib/runtime-switch';
import { ChildStoreManager } from '@/sync/child-store';
import { SessionMessageLoader } from '@/sync/session-message-loader';

import { isSpaceArchiveDirectory, refreshSpaceArchives, useSpaceArchivesStore } from './space-archives';

// Import before the page exists; the first archive read starts its runtime subscription.
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { location: new URL('http://localhost') }) });

const OLD_HOST = 'https://old-host.test';
const NEW_HOST = 'https://new-host.test';
const DIRECTORY = '/data/spaces/archive/a1b2c3d4e5f6';
const launched = { apiBaseUrl: getRuntimeApiBaseUrl(), runtimeKey: getRuntimeKey() };
const emptyPage: MessagePage = { items: [], cursor: {} };
const oldHostArchives = () => Response.json({ archives: [{ spaceId: 'a1b2c3d4e5f6', name: 'Calculator Space', directory: DIRECTORY }] });

/** The old host's answer to its archive list; a test holds it back by putting a pending one here. */
let oldHostList: () => Response | Promise<Response>;
let wire: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>>;

beforeEach(() => {
  oldHostList = oldHostArchives;
  wire = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname !== '/api/openchamber/spaces/archives') return Response.json({});
    return url.origin === OLD_HOST ? oldHostList() : Response.json({ archives: [] });
  });
  switchRuntimeEndpoint({ apiBaseUrl: OLD_HOST });
});
afterEach(() => {
  switchRuntimeEndpoint(launched);
  useSpaceArchivesStore.getState().resetForRuntimeSwitch();
  wire.mockRestore();
});
afterAll(() => {
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

test('a live folder on another host at the path of the previous host\'s archive keeps its pending items', async () => {
  const inboxReads: string[] = [];
  const sdk = {
    getSessionMessages: async () => emptyPage,
    getSessionInbox: async (sessionID: string) => {
      inboxReads.push(sessionID);
      const pending = projectInboxMessage(
        { type: 'user', payload: { text: '2 + 3', files: [], agents: [] } },
        { sessionID, messageID: 'inbox_pending', created: 2 },
      );
      return pending ? [pending] : [];
    },
  };
  const childStores = new ChildStoreManager();
  const loader = new SessionMessageLoader(childStores, { sdk, runtimeKey: getRuntimeKey() });
  try {
    await refreshSpaceArchives();
    await loader.ensure({ directory: DIRECTORY, sessionID: 'session-calculator' }, { reason: 'navigation' });
    expect(inboxReads).toEqual([]);

    // The window moves to another host with no app-wide reset installed, as Mini Chat does.
    switchRuntimeEndpoint({ apiBaseUrl: NEW_HOST });
    loader.configure({ sdk, runtimeKey: getRuntimeKey() });
    await loader.ensure({ directory: DIRECTORY, sessionID: 'session-sum' }, { reason: 'navigation' });

    expect(inboxReads).toEqual(['session-sum']);
    expect(childStores.getChild(DIRECTORY)?.getState().message['session-sum']?.map((message) => message.id)).toEqual(['inbox_pending']);
  } finally {
    loader.dispose();
    childStores.disposeAll();
  }
});

test('the same host announced again keeps its archive list', async () => {
  await refreshSpaceArchives();
  switchRuntimeEndpoint({ apiBaseUrl: OLD_HOST });
  expect(isSpaceArchiveDirectory(DIRECTORY)).toBe(true);
});

test('a list read that a host switch overtook names nothing on the next host', async () => {
  let answer!: (response: Response) => void;
  let reachOldHost!: () => void;
  const reachedOldHost = new Promise<void>((resolve) => { reachOldHost = resolve; });
  const held = new Promise<Response>((resolve) => { answer = resolve; });
  oldHostList = () => { reachOldHost(); return held; };
  const overtaken = refreshSpaceArchives();
  await reachedOldHost;
  switchRuntimeEndpoint({ apiBaseUrl: NEW_HOST });
  answer(oldHostArchives());
  await overtaken;
  expect(isSpaceArchiveDirectory(DIRECTORY)).toBe(false);
  await refreshSpaceArchives();
  expect(useSpaceArchivesStore.getState().byDirectory?.size).toBe(0);
});
