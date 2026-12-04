import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { useLayoutEffect, useState } from 'react';
import { useStore } from 'zustand';
import type { Message, Session, ToolPart } from '@/lib/opencode/model';
import { useSyncRuntime } from '@/sync/sync-runtime-context';

import { drawn, failureNotice, frame, nativeCase, pendingNotice, plotOf, workSession } from './nativePage.fixture';
import {
  GRANT_PATH, PLOT_DATA_URL, RAW_PATH, SESSION_ID,
  conversationSession, installRetainedPageStand, loadRetainedPageApp, reportOutstanding, retainedCase,
} from './retainedPage.fixture';

const ARCHIVE = { spaceId: 'abc123abc123', name: 'Calculator', directory: '/data/spaces/archive/abc123abc123' };
const ARCHIVES_PATH = '/api/openchamber/spaces/archives';
const MESSAGE_PATH = `/api/session/${SESSION_ID}/message/msg-1`;
const POLICY = /^<!doctype html><meta http-equiv="Content-Security-Policy"/;

const stand = installRetainedPageStand();
const { ShownPage } = await import('./ShownPage');
const { ChatColumnSessionContext } = await import('@/components/chat/chatColumnSession');
const { opencodeClient } = await import('@/lib/opencode/client');
const { refreshSpaceArchives, useSpaceArchivesStore } = await import('@/lib/spaces/space-archives');
let app: Awaited<ReturnType<typeof loadRetainedPageApp>>;
let mounted: { unmount: () => void }[] = [];
const mount = (node: React.ReactNode) => {
  const view = app.mount(node);
  mounted.push(view);
  return view;
};

/**
 * The chat as the host imports it when its Space is deleted (`archivedChatOf`):
 * its id, title and times under the archive's directory, with every marker gone.
 */
const archivedSession = (): Session => {
  const { time, ...record } = conversationSession(false);
  return { ...record, directory: ARCHIVE.directory, time: { ...time, archived: 2 } };
};

type Transcript = ReturnType<ReturnType<typeof useSyncRuntime>['childStores']['ensureChild']>;
const StoredPage = ({ transcript, messageId }: { readonly transcript: Transcript; readonly messageId: string }) => {
  const part = useStore(transcript, (state) => state.part[messageId]?.[0]);
  return part?.type === 'tool' ? <ShownPage part={part} /> : null;
};
type Stored = {
  readonly info: Message; readonly part: ToolPart;
  /** The store's own session list. A projected archive can open with its messages and an empty list. */
  readonly listed: readonly Session[]; readonly directory?: string;
};
/** A directory's own store as a history page fills it, and the chat column that reads its transcript from there. */
function StoredTranscript({ info, part, listed, directory = ARCHIVE.directory }: Stored) {
  const { childStores } = useSyncRuntime();
  const [transcript, setTranscript] = useState<Transcript | null>(null);
  useLayoutEffect(() => {
    const store = childStores.ensureChild(directory, { bootstrap: false });
    store.setState({ session: [...listed], message: { [info.sessionID]: [info] }, part: { [info.id]: [part] } });
    setTranscript(() => store);
  }, [childStores, directory, info, listed, part]);
  return transcript ? (
    <ChatColumnSessionContext.Provider value={{ sessionId: info.sessionID, directory }}>
      <StoredPage transcript={transcript} messageId={info.id} />
    </ChatColumnSessionContext.Provider>
  ) : null;
}
const assistant = (): Message => ({
  id: 'msg-1', sessionID: SESSION_ID, role: 'assistant', time: { created: 1, completed: 2 },
  modelID: 'model', providerID: 'provider', agent: 'build',
});
/** The whole message as the server's message route answers it, with the call's result in place. */
const wholeMessage = (call: ToolPart) => {
  if (call.state.status !== 'completed') throw new Error('Only a settled call has a result to deliver');
  const { input, output, metadata } = call.state;
  return Response.json({ data: {
    id: call.messageID, type: 'assistant', time: { created: 1, completed: 2 }, agent: 'build',
    model: { id: 'model', providerID: 'provider' }, finish: 'stop', cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    content: [{
      type: 'tool', id: call.callID, name: call.tool, executed: true, time: { created: 1, ran: 1, completed: 2 },
      state: { status: 'completed', input, content: [{ type: 'text', text: output }], metadata },
    }],
  } });
};
const archives = (url: URL) => (url.pathname === ARCHIVES_PATH ? Response.json({ archives: [ARCHIVE] }) : undefined);
/** Every read that could put a page on screen: either owner's snapshot, the live image grant and file, and the call's message. */
const reads = () => stand.paths().filter((path) => path.startsWith('/api/bots/work/') || path.startsWith('/api/projects/')
  || path === GRANT_PATH || path === RAW_PATH || /^\/api\/session\/[^/]+\/message/.test(path));

beforeAll(async () => { app = await loadRetainedPageApp(); });
afterEach(() => {
  for (const view of mounted) view.unmount();
  mounted = [];
  useSpaceArchivesStore.getState().resetForRuntimeSwitch();
  reportOutstanding();
});
afterAll(async () => { await stand.restore(); });

describe('a work chat reopened from the archive of its deleted Space', () => {
  test('draws the page the host retained, and reads no file of the deleted Space', async () => {
    // Given a work chat the archive kept without its marker, whose result names its capture.
    const page = nativeCase('a');
    app.openSession(archivedSession());
    stand.serve((url) => archives(url) ?? (url.pathname === page.path ? Response.json(page.read()) : undefined));

    // When the transcript draws the call.
    const view = mount(<ShownPage part={page.answered()} />);

    // Then the retained bytes draw under the retained policy, from the host's read alone.
    const retained = await frame(view.host);
    expect(POLICY.test(retained.srcdoc)).toBe(true);
    expect(plotOf(retained.srcdoc)).toBe(PLOT_DATA_URL);
    expect(reads()).toEqual([page.path]);
  });

  test('completes the exact message of a history page before it reads the retained page', async () => {
    // Given the archived chat's transcript as a history page delivers it: the call's result is left out.
    const page = nativeCase('b');
    const info = assistant();
    const completed = spyOn(opencodeClient, 'getToolContentMessage').mockResolvedValue({ info, parts: [page.answered()] });
    try {
      app.openSession(archivedSession());
      stand.serve((url) => archives(url) ?? (url.pathname === page.path ? Response.json(page.read()) : undefined));

      // When the transcript draws the call.
      const view = mount(<StoredTranscript info={info} part={page.shelled()} listed={[archivedSession()]} />);

      // Then that one message is completed from the archive, and the retained bytes draw with no file read.
      expect(plotOf((await frame(view.host)).srcdoc)).toBe(PLOT_DATA_URL);
      expect(completed.mock.calls).toEqual([[SESSION_ID, 'msg-1', ARCHIVE.directory]]);
      expect(reads()).toEqual([page.path]);
    } finally {
      completed.mockRestore();
    }
  });

  test('completes a history page from the archive\'s address when no directory store lists the chat', async () => {
    // Given the projected archive as it can open: the store holds the transcript and lists no session,
    // so nothing but the archive list says where the chat lives.
    const page = nativeCase('ab');
    app.openSession(archivedSession());
    stand.serve((url) => archives(url)
      ?? (url.pathname === MESSAGE_PATH ? wholeMessage(page.answered()) : undefined)
      ?? (url.pathname === page.path ? Response.json(page.read()) : undefined));

    // When the transcript draws the shelled call.
    const view = mount(<StoredTranscript info={assistant()} part={page.shelled()} listed={[]} />);

    // Then the exact message is read once at the archive's address, and the retained bytes draw from the host's read.
    expect(plotOf((await frame(view.host)).srcdoc)).toBe(PLOT_DATA_URL);
    expect(reads()).toEqual([MESSAGE_PATH, page.path]);
    expect(stand.requests.filter((request) => request.path === MESSAGE_PATH).map((request) => request.directory)).toEqual([ARCHIVE.directory]);
  });

  test('holds the page back until the archive list says where the chat lives', async () => {
    // Given an archived chat opened before the app has read which directories are archives.
    const page = nativeCase('c');
    let answer: (response: Response) => void = () => {};
    app.openSession(archivedSession());
    stand.serve((url) => {
      if (url.pathname === ARCHIVES_PATH) return new Promise<Response>((resolve) => { answer = resolve; });
      return url.pathname === page.path ? Response.json(page.read()) : undefined;
    });

    // When the transcript draws the call.
    const asked = stand.request(ARCHIVES_PATH);
    const view = mount(<ShownPage part={page.answered()} />);
    await asked;

    // Then nothing of the page is mounted and nothing is read for it yet.
    await pendingNotice(view.host);
    expect(drawn(view.host)).toEqual([]);
    expect(reads()).toEqual([]);

    // When the archive list arrives.
    answer(Response.json({ archives: [ARCHIVE] }));

    // Then the retained bytes draw from the host's read alone.
    expect(plotOf((await frame(view.host)).srcdoc)).toBe(PLOT_DATA_URL);
    expect(reads()).toEqual([page.path]);
  });

  test('reads the archive list again when the list at hand predates the deletion', async () => {
    // Given a window that read the archive list while the Space still existed, and a chat archived since.
    const page = nativeCase('0');
    stand.serve((url) => (url.pathname === ARCHIVES_PATH ? Response.json({ archives: [] }) : undefined));
    await refreshSpaceArchives();
    app.openSession(archivedSession());
    stand.serve((url) => archives(url) ?? (url.pathname === page.path ? Response.json(page.read()) : undefined));

    // When the transcript draws the call.
    const asked = stand.request(ARCHIVES_PATH);
    const view = mount(<ShownPage part={page.answered()} />);
    await asked;

    // Then the page waited for a fresh list, and the retained bytes draw with no file of the Space read.
    expect(plotOf((await frame(view.host)).srcdoc)).toBe(PLOT_DATA_URL);
    expect(reads()).toEqual([page.path]);
  });

  test('reports a failure when the archive list cannot be read, and reads it again on retry', async () => {
    // Given an archived chat whose archive list the server refuses.
    const page = nativeCase('d');
    let recovered = false;
    app.openSession(archivedSession());
    stand.serve((url) => {
      if (url.pathname === ARCHIVES_PATH) return recovered ? Response.json({ archives: [ARCHIVE] }) : Response.json({}, { status: 500 });
      return url.pathname === page.path ? Response.json(page.read()) : undefined;
    });

    // When the transcript draws the call.
    const view = mount(<ShownPage part={page.answered()} />);

    // Then it reports the failure and reads nothing of the page, the deleted Space's files included.
    const failure = await failureNotice(view.host);
    expect(drawn(view.host)).toEqual([]);
    expect(reads()).toEqual([]);

    // When the list becomes readable and the reader tries again.
    recovered = true;
    failure.querySelector('button')?.click();

    // Then the retained bytes draw.
    expect(plotOf((await frame(view.host)).srcdoc)).toBe(PLOT_DATA_URL);
    expect(reads()).toEqual([page.path]);
  });

  test('shows a failure when the host refuses the named page, and never falls back to the Space\'s files', async () => {
    // Given an archived chat whose named capture the host no longer gives out.
    const page = nativeCase('e');
    app.openSession(archivedSession());
    stand.serve((url) => archives(url)
      ?? (url.pathname === page.path ? Response.json({ code: 'BOT_PROJECT_ACCESS_REQUIRED' }, { status: 403 }) : undefined));

    // When the transcript draws the call.
    const view = mount(<ShownPage part={page.answered()} />);

    // Then it offers a retry and mounts nothing of the page the call wrote.
    expect((await failureNotice(view.host)).querySelector('button')).not.toBeNull();
    expect(drawn(view.host)).toEqual([]);
    expect(reads()).toEqual([page.path]);
  });

  test('reports a page as not retained when its result names another call\'s capture', async () => {
    // Given an archived chat whose result names a capture that is not this call's.
    const page = nativeCase('f');
    const other = { ...page.artifact(page.artifactId, { sessionId: SESSION_ID, messageId: 'msg-1', callId: 'call-other' }), publication: 'captured' };
    app.openSession(archivedSession());
    stand.serve(archives);

    // When the transcript draws the call.
    const view = mount(<ShownPage part={page.answered(other)} />);

    // Then nothing draws, nothing is read and there is no retry.
    expect((await failureNotice(view.host)).querySelector('button')).toBeNull();
    expect(drawn(view.host)).toEqual([]);
    expect(reads()).toEqual([]);
  });
});

describe('an archived chat whose page nothing retained natively', () => {
  for (const { page: kind, call } of [
    { page: 'a settled page that declares no capture', call: () => nativeCase('1', { artifactFor: null }).answered(null) },
    { page: 'a history page that declares no capture', call: () => nativeCase('2', { artifactFor: null }).shelled() },
    { page: 'a waiting page that declares no capture', call: () => nativeCase('3', { artifactFor: null }).waiting() },
    { page: 'an item conversation\'s page', call: () => retainedCase('4').call({ html: '<img src="/repo/plot.png">' }) },
  ]) test(`draws ${kind} as any chat does, and asks nothing about archives or owners`, async () => {
    // Given an archived chat whose call gives no sign of a native capture.
    app.openSession(archivedSession());
    stand.serve(() => undefined);

    // When the transcript draws the call.
    const granted = stand.request(GRANT_PATH);
    mount(<ShownPage part={call()} />);

    // Then the live image read starts, with no archive list, completion or owner read before it.
    expect(await granted).toBe(GRANT_PATH);
    expect(reads()).toEqual([GRANT_PATH]);
    expect(stand.paths()).not.toContain(ARCHIVES_PATH);
  });

  for (const { result, digit, named } of [
    { result: 'names no capture', digit: '5', named: () => null },
    { result: 'names an item\'s capture', digit: '6', named: () => retainedCase('6').captured.openchamber.artifact },
  ]) test(`draws a page that declared a capture live when its result ${result}`, async () => {
    // Given an archived chat whose call asked for a capture, with a whole result that names no native one.
    const page = nativeCase(digit);
    app.openSession(archivedSession());
    stand.serve(archives);

    // When the transcript draws the call.
    const granted = stand.request(GRANT_PATH);
    mount(<ShownPage part={page.answered(named())} />);

    // Then it draws as it did before archives were consulted: live, with no owner asked.
    expect(await granted).toBe(GRANT_PATH);
    expect(reads()).toEqual([GRANT_PATH]);
  });

  test('reads no message of a history page that declares no capture', async () => {
    // Given the archived chat's transcript in its own store, with a shelled call that asked for no capture.
    const page = nativeCase('8', { artifactFor: null });
    const info = assistant();
    const completed = spyOn(opencodeClient, 'getToolContentMessage').mockResolvedValue({ info, parts: [page.answered(null)] });
    try {
      app.openSession(archivedSession());
      stand.serve(() => undefined);

      // When the transcript draws the call.
      const granted = stand.request(GRANT_PATH);
      mount(<StoredTranscript info={info} part={page.shelled()} listed={[archivedSession()]} />);

      // Then the page draws live at once: no message is completed and no archive list is read for it.
      expect(await granted).toBe(GRANT_PATH);
      expect(completed.mock.calls).toEqual([]);
      expect(stand.paths()).not.toContain(ARCHIVES_PATH);
    } finally {
      completed.mockRestore();
    }
  });

  test('draws a declared capture live in a chat that was never archived, and reads no archive list', async () => {
    // Given an ordinary session nobody archived, whose result happens to carry a native reference.
    const page = nativeCase('7');
    app.openSession(conversationSession(false));
    stand.serve(() => undefined);

    // When the transcript draws the call.
    const granted = stand.request(GRANT_PATH);
    mount(<ShownPage part={page.answered()} />);

    // Then the page stays ordinary, with nothing asked about archives or owners.
    expect(await granted).toBe(GRANT_PATH);
    expect(reads()).toEqual([GRANT_PATH]);
    expect(stand.paths()).not.toContain(ARCHIVES_PATH);
  });

  test('draws a declared capture live in an archived chat that no Space archive holds', async () => {
    // Given a chat the user archived in a project folder, whose result happens to carry a native reference.
    const page = nativeCase('9');
    app.openSession({ ...archivedSession(), directory: '/repo' });
    stand.serve(archives);

    // When the transcript draws the call.
    const granted = stand.request(GRANT_PATH);
    mount(<ShownPage part={page.answered()} />);

    // Then a fresh archive list places it nowhere, and the page draws live with no owner asked.
    expect(await granted).toBe(GRANT_PATH);
    expect(reads()).toEqual([GRANT_PATH]);
    expect(stand.paths().filter((path) => path === ARCHIVES_PATH)).toHaveLength(1);
  });
});

describe('a history page of a chat that no directory store lists and no archive list places', () => {
  test('reports a failure for a work chat without asking for its message', async () => {
    // Given a live work chat whose transcript is on screen while its directory's store lists no session.
    // A work chat is never looked up in the archive list, so it has no address from there either.
    const page = nativeCase('cd');
    app.openSession(workSession());
    stand.serve((url) => (url.pathname === MESSAGE_PATH ? wholeMessage(page.answered()) : undefined));

    // When the transcript draws the shelled call.
    const view = mount(<StoredTranscript info={assistant()} part={page.shelled()} listed={[]} directory="/repo" />);

    // Then nothing places the chat: it offers a retry and reads neither the message nor a page.
    expect((await failureNotice(view.host)).querySelector('button')).not.toBeNull();
    expect(drawn(view.host)).toEqual([]);
    expect(reads()).toEqual([]);
  });
});
