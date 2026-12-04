import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { z } from 'zod';

import {
  NATIVE_HTML as HTML, drawn, failureNotice, frame, nativeCase, pendingNotice, plotOf, workSession,
} from './nativePage.fixture';
import {
  ANSWER_PATH, GRANT_PATH, PLOT_DATA_URL, RAW_PATH, SESSION_ID,
  appears, conversationSession, installRetainedPageStand, loadRetainedPageApp, pageIn, reportOutstanding,
} from './retainedPage.fixture';

const FORM_HTML = '<!doctype html><html><body><button class="oc-button">Ship it</button></body></html>';
const POLICY = /^<!doctype html><meta http-equiv="Content-Security-Policy"/;
const answerSchema = z.object({ sessionId: z.string(), callId: z.string(), summary: z.string() });

const stand = installRetainedPageStand();
const { ShownPage } = await import('./ShownPage');
const { switchRuntimeEndpoint } = await import('@/lib/runtime-switch');
let app: Awaited<ReturnType<typeof loadRetainedPageApp>>;
let mounted: { unmount: () => void }[] = [];
const mount = (node: React.ReactNode) => {
  const view = app.mount(node);
  mounted.push(view);
  return view;
};

/** Every read that could put a page on screen: either owner's snapshot, the live image grant and file, and the call's message. */
const reads = () => stand.paths().filter((path) => path.startsWith('/api/bots/work/') || path.startsWith('/api/projects/')
  || path === GRANT_PATH || path === RAW_PATH || /^\/api\/session\/[^/]+\/message/.test(path));

beforeAll(async () => { app = await loadRetainedPageApp(); });
afterEach(() => { for (const view of mounted) view.unmount(); mounted = []; app.announceWaiting(null); reportOutstanding(); });
afterAll(async () => { await stand.restore(); });

describe('a page a work chat drew', () => {
  test('stays the live page while it waits, and takes its answer', async () => {
    // Given a work chat whose render call waits on the server and names no capture yet.
    const page = nativeCase('a', { html: FORM_HTML });
    app.openSession(workSession());
    app.announceWaiting(page.callId);
    stand.serve((url) => (url.pathname === ANSWER_PATH ? Response.json({}) : undefined));

    // When the transcript draws the call and the page submits.
    const view = mount(<ShownPage part={page.waiting()} />);
    const live = await pageIn(view.host);
    const answered = stand.request(ANSWER_PATH);
    live.submit();
    await answered;

    // Then the answer reaches the call that drew the page, and no owner was asked for a snapshot.
    const sent = stand.requests.find((request) => request.path === ANSWER_PATH);
    expect(answerSchema.parse(JSON.parse(sent?.body ?? ''))).toEqual({ sessionId: SESSION_ID, callId: page.callId, summary: 'Ship it' });
    expect(POLICY.test((await frame(view.host)).srcdoc)).toBe(false);
    expect(stand.paths()).not.toContain(page.path);
  });

  test('draws the retained bytes once its result names them, and reads nothing else', async () => {
    // Given a page that waits, drawn live from the call, whose checkout is gone by the time the call settles.
    const page = nativeCase('b');
    app.openSession(workSession());
    app.announceWaiting(page.callId);
    stand.serve(() => undefined);
    const live = stand.request(GRANT_PATH);
    const view = mount(<ShownPage part={page.waiting()} />);
    await live;

    // When the call settles with a result that names its capture.
    stand.serve((url) => (url.pathname === page.path ? Response.json(page.read()) : undefined));
    app.announceWaiting(null);
    view.update(<ShownPage part={page.answered()} />);

    // Then the host's snapshot draws under the retained policy, with the captured image in place of its path.
    const retained = await appears('the retained frame', () => {
      const shown = view.host.querySelector('iframe');
      return shown && POLICY.test(shown.srcdoc) ? shown : null;
    });
    expect(plotOf(retained.srcdoc)).toBe(PLOT_DATA_URL);
    expect(reads()).toEqual([page.path]);
    expect((await appears('the answer line', () => view.host.querySelector('[data-html-render-status="answered"]'))).textContent).toContain('Ship it');
  });

  for (const { answers, digit, other } of [
    { answers: 'another call\'s page', digit: '1', other: (page: ReturnType<typeof nativeCase>) => page.artifact(page.artifactId, { sessionId: SESSION_ID, messageId: 'msg-1', callId: 'call-other' }) },
    { answers: 'another message\'s page', digit: '2', other: (page: ReturnType<typeof nativeCase>) => page.artifact(page.artifactId, { sessionId: SESSION_ID, messageId: 'msg-other', callId: page.callId }) },
    { answers: 'another chat\'s page', digit: '3', other: (page: ReturnType<typeof nativeCase>) => page.artifact(page.artifactId, { sessionId: 'ses_other', messageId: 'msg-1', callId: page.callId }) },
    { answers: 'another artifact', digit: '4', other: (page: ReturnType<typeof nativeCase>) => page.artifact(`artifact_${'0'.repeat(64)}`) },
    { answers: 'an item\'s page', digit: '5', other: (page: ReturnType<typeof nativeCase>) => ({
      ...page.artifact(), source: { sessionId: SESSION_ID, callId: page.callId, messageId: 'msg-1', producer: { role: 'conversation' } },
    }) },
  ]) test(`shows a failure and draws nothing when the host answers with ${answers}`, async () => {
    // Given a settled call whose host answers with a snapshot that is not this call's.
    const page = nativeCase(digit);
    let recovered = false;
    app.openSession(workSession());
    stand.serve((url) => {
      if (url.pathname !== page.path) return undefined;
      return Response.json(recovered ? page.read() : page.read(other(page)));
    });

    // When the transcript draws the call.
    const view = mount(<ShownPage part={page.answered()} />);

    // Then it reports the failure and mounts neither that snapshot nor the page the call wrote.
    const failure = await failureNotice(view.host);
    expect(drawn(view.host)).toEqual([]);
    expect(reads()).toEqual([page.path]);

    // When the host answers with this call's snapshot and the reader tries again.
    recovered = true;
    failure.querySelector('button')?.click();

    // Then the retained bytes draw from the second read alone.
    expect(plotOf((await frame(view.host)).srcdoc)).toBe(PLOT_DATA_URL);
    expect(reads()).toEqual([page.path, page.path]);
  });

  for (const { names, digit, named } of [
    { names: 'another call\'s capture', digit: '6', named: (page: ReturnType<typeof nativeCase>) => ({
      ...page.artifact(page.artifactId, { sessionId: SESSION_ID, messageId: 'msg-1', callId: 'call-other' }), publication: 'captured',
    }) },
    { names: 'another message\'s capture', digit: '6a', named: (page: ReturnType<typeof nativeCase>) => ({
      ...page.artifact(page.artifactId, { sessionId: SESSION_ID, messageId: 'msg-other', callId: page.callId }), publication: 'captured',
    }) },
    { names: 'another chat\'s capture', digit: '6b', named: (page: ReturnType<typeof nativeCase>) => ({
      ...page.artifact(page.artifactId, { sessionId: 'ses_other', messageId: 'msg-1', callId: page.callId }), publication: 'captured',
    }) },
    { names: 'an item\'s capture', digit: '7', named: (page: ReturnType<typeof nativeCase>) => ({
      ...page.artifact(), publication: 'published', interaction: 'none',
      source: { sessionId: SESSION_ID, callId: page.callId, messageId: 'msg-1', producer: { role: 'conversation' } },
    }) },
    { names: 'a capture this client cannot read', digit: '8', named: () => ({ id: '../other' }) },
  ]) test(`reports a page as not retained when its result names ${names}, and reads nothing for it`, async () => {
    // Given a settled call whose result says a page was retained, but not as this call's native capture.
    const page = nativeCase(digit);
    app.openSession(workSession());
    stand.serve(() => undefined);

    // When the transcript draws the call.
    const view = mount(<ShownPage part={page.answered(named(page))} />);

    // Then it draws neither a snapshot nor the call's input, offers no retry, and asks no owner.
    const failure = await failureNotice(view.host);
    expect(failure.querySelector('button')).toBeNull();
    expect(drawn(view.host)).toEqual([]);
    expect(reads()).toEqual([]);
  });

  test('waits for a capture the host has not attached yet, then draws it', async () => {
    // Given a call that settled a moment before the host attached its capture.
    const page = nativeCase('aa');
    let attached = false;
    app.openSession(workSession());
    stand.serve((url) => {
      if (url.pathname !== page.path) return undefined;
      return attached ? Response.json(page.read()) : Response.json({ code: 'BOT_ARTIFACT_NOT_FOUND' }, { status: 404 });
    });

    // When the transcript draws the call and the host finishes attaching.
    const first = stand.request(page.path);
    const view = mount(<ShownPage part={page.answered()} />);
    await first;
    attached = true;
    const second = stand.request(page.path);
    await second;

    // Then the page waited through the first answer without reporting a failure, and draws the retained bytes.
    expect(view.host.querySelector('[data-retained-page="failed"]')).toBeNull();
    expect(plotOf((await frame(view.host)).srcdoc)).toBe(PLOT_DATA_URL);
    expect(reads()).toEqual([page.path, page.path]);
  });

  test('reports a failure once the host still holds no such page', async () => {
    // Given a settled call whose capture the host never attached.
    const page = nativeCase('ab');
    app.openSession(workSession());
    stand.serve((url) => (url.pathname === page.path ? Response.json({ code: 'BOT_ARTIFACT_NOT_FOUND' }, { status: 404 }) : undefined));

    // When the transcript draws the call and the wait for the host runs out.
    const view = mount(<ShownPage part={page.answered()} />);
    const failure = await failureNotice(view.host);

    // Then the wait ended after a bounded number of reads, with a retry and nothing of the page mounted.
    expect(failure.querySelector('button')).not.toBeNull();
    expect(drawn(view.host)).toEqual([]);
    expect(reads()).toEqual(Array.from({ length: 5 }, () => page.path));
  }, 10_000);

  test('draws a page nothing retained from the call, as any chat does', async () => {
    // Given a settled call whose whole result names no capture.
    const page = nativeCase('c');
    app.openSession(workSession());
    stand.serve(() => undefined);

    // When the transcript draws the call.
    const granted = stand.request(GRANT_PATH);
    mount(<ShownPage part={page.answered(null)} />);

    // Then the live image read starts and no owner is asked.
    expect(await granted).toBe(GRANT_PATH);
    expect(reads()).toEqual([GRANT_PATH]);
  });

  test('draws nothing of a settled call until its result is at hand', async () => {
    // Given a settled call from a history page, whose result has not been loaded.
    const page = nativeCase('d');
    app.openSession(workSession());
    stand.serve((url) => (url.pathname === page.path ? Response.json(page.read()) : undefined));

    // When the transcript draws the call.
    const view = mount(<ShownPage part={page.shelled()} />);

    // Then the page waits: the call's input never stands in for a page its result may name.
    await pendingNotice(view.host);
    expect(drawn(view.host)).toEqual([]);
    expect(stand.paths()).not.toContain(GRANT_PATH);
    expect(stand.paths()).not.toContain(page.path);

    // When the whole result arrives and names the capture.
    view.update(<ShownPage part={page.answered()} />);

    // Then the retained bytes draw.
    expect(plotOf((await frame(view.host)).srcdoc)).toBe(PLOT_DATA_URL);
    expect(stand.paths()).not.toContain(GRANT_PATH);
  });
});

describe('a native capture outside a work chat', () => {
  test('is never read for an item conversation, whose page stays not retained', async () => {
    // Given an item's conversation whose render result carries a native reference.
    const page = nativeCase('f');
    app.openSession(conversationSession(true));
    stand.serve(() => undefined);

    // When the transcript draws the call.
    const view = mount(<ShownPage part={page.answered()} />);

    // Then the page is reported as not retained, and neither owner is asked.
    expect((await failureNotice(view.host)).querySelector('button')).toBeNull();
    expect(drawn(view.host)).toEqual([]);
    expect(reads()).toEqual([]);
  });
});

describe('a runtime switch under a retained work page', () => {
  const OTHER = HTML.replace('Ship it', 'Other runtime');
  const otherRead = (page: ReturnType<typeof nativeCase>) => {
    const read = page.read();
    return { ...read, payload: { ...read.payload, body: { format: 'html', content: OTHER } } };
  };

  test('reads the page again instead of drawing what the earlier runtime answered', async () => {
    // Given a retained page the first runtime answered, drawn and remembered.
    const page = nativeCase('9');
    app.openSession(workSession());
    stand.serve((url) => {
      if (url.pathname !== page.path) return undefined;
      return Response.json(url.host === 'other.test' ? otherRead(page) : page.read());
    });
    const view = mount(<ShownPage part={page.answered()} />);
    expect((await frame(view.host)).srcdoc).toContain('Ship it');

    // When the app switches to another runtime.
    const asked = stand.request(page.path);
    switchRuntimeEndpoint({ apiBaseUrl: 'http://other.test', runtimeKey: 'other-runtime' });
    await asked;

    // Then the new runtime's snapshot draws, from a read of its own.
    const redrawn = await appears('the other runtime\'s page', () => {
      const shown = view.host.querySelector('iframe');
      return shown?.srcdoc.includes('Other runtime') ? shown : null;
    });
    expect(redrawn.srcdoc).not.toContain('Ship it');
    expect(reads()).toEqual([page.path, page.path]);
  });

  test('drops an answer that arrives from the runtime it left', async () => {
    // Given a read the current runtime has not answered yet.
    const page = nativeCase('0');
    let answerEarlier: (response: Response) => void = () => {};
    let answerCurrent: (response: Response) => void = () => {};
    app.openSession(workSession());
    stand.serve((url) => {
      if (url.pathname !== page.path) return undefined;
      return new Promise<Response>((resolve) => {
        if (url.host === 'third.test') answerCurrent = resolve;
        else answerEarlier = resolve;
      });
    });
    const first = stand.request(page.path);
    const view = mount(<ShownPage part={page.answered()} />);
    await first;

    // When the app switches runtime, and the runtime it left answers before the new one does.
    const second = stand.request(page.path);
    switchRuntimeEndpoint({ apiBaseUrl: 'http://third.test', runtimeKey: 'third-runtime' });
    await second;
    answerEarlier(Response.json(page.read()));
    answerCurrent(Response.json(otherRead(page)));

    // Then the first page on screen is the current runtime's: the earlier answer never drew.
    expect((await frame(view.host)).srcdoc).toContain('Other runtime');
  });
});
