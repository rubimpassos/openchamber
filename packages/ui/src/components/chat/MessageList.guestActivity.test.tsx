import { afterEach, beforeEach, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';
import { OpenCode } from '@opencode/client';
import { SyncProvider } from '@/sync/sync-context';
import type { MessageListHandle } from './MessageList';
import { ChatColumnSessionContext } from './chatColumnSession';
import { I18nProvider } from '@/lib/i18n';
import { useUIStore } from '@/stores/useUIStore';
import { useGuestsStore } from '@/lib/guests/store';
import type { InstalledGuest } from '@/lib/guests/types';
import type { ChatMessageEntry } from './lib/turns/types';
import { ThemeSystemProvider } from '@/contexts/ThemeSystemContext';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import type { RuntimeAPIs } from '@/lib/api/types';

const { default: MessageList } = await import('./MessageList');

const SESSION = 'guest-activity';
const extension: InstalledGuest = {
    id: 'tasks', name: 'Tasks', icon: 'robot-2', enabled: true, capabilities: { requested: [], granted: [] },
    messages: [{
        match: '^\\[TASK (?<status>DONE|FAILED)\\][\\s\\S]*?\\*\\*Description:\\*\\* (?<description>.+)',
        name: 'Background task', title: 'Background task {match.status}', subtitle: '{match.description}', tone: 'success',
    }],
};
const NOTICE = '<system-reminder>\n[TASK DONE]\n**Description:** Find the auth middleware\n</system-reminder>\n<!-- SENT BY TASKS -->';

const user = (id: string, text: string, created: number): ChatMessageEntry => ({
    info: { id, sessionID: SESSION, role: 'user', time: { created } },
    parts: [{ id: `${id}-text`, sessionID: SESSION, messageID: id, type: 'text', text }],
});
const assistant = (id: string, created: number, finish: 'tool-calls' | 'stop', text: string): ChatMessageEntry => ({
    info: { id, sessionID: SESSION, role: 'assistant', agent: 'build', providerID: 'mock', modelID: 'mock', finish, time: { created, completed: created + 1 } },
    parts: [
        { id: `${id}-text`, sessionID: SESSION, messageID: id, type: 'text', text, time: { start: created, end: created + 1 } },
        ...(finish === 'tool-calls' ? [{
            id: `${id}-read`, sessionID: SESSION, messageID: id, type: 'tool' as const, tool: 'read', callID: `${id}-read`,
            state: { status: 'completed' as const, input: { filePath: '/repo/auth.ts' }, output: 'code', metadata: {}, time: { start: created, end: created + 1 } },
        }] : []),
    ],
});

const prompt = [user('prompt', 'Find the middleware.', 1), assistant('prompt-answer', 2, 'stop', 'Launched a task.')];
// A turn's fold state outlives the list (`useTurnExpansion` keeps it per turn id), so each test opens its own turn.
let noticeId = 'notice';
let testIndex = 0;
const noticeTurnOf = () => [
    user(noticeId, NOTICE, 10),
    assistant(`${noticeId}-step`, 11, 'tool-calls', 'Reading the result first.'),
    assistant(`${noticeId}-answer`, 13, 'stop', 'It lives in auth.ts.'),
];

let host: HTMLElement;
let root: Root;
let restore: () => Promise<void>;
let flush: () => Promise<void>;
const ref = React.createRef<MessageListHandle>();

beforeEach(() => {
    testIndex += 1;
    noticeId = `notice-${testIndex}`;
    const dom = new Window({ url: 'https://app.test' });
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;
    const requestAnimationFrame = (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame; };
    const cancelAnimationFrame = (id: number) => { frames.delete(id); };
    Object.assign(dom, { requestAnimationFrame, cancelAnimationFrame });
    const matchMedia = dom.matchMedia.bind(dom);
    dom.matchMedia = (query) => {
        const result = matchMedia(query);
        if (query.includes('prefers-reduced-motion')) Object.defineProperty(result, 'matches', { value: true });
        return result;
    };
    Object.defineProperties(dom.HTMLElement.prototype, {
        clientHeight: { configurable: true, get: () => 2400 },
        clientWidth: { configurable: true, get: () => 800 },
    });
    // A tall scroller over short rows, so the list mounts every row of these short transcripts.
    dom.HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
        return new dom.DOMRect(0, 0, 800, this.style.overflowY === 'auto' ? 2400 : 40);
    };
    const values = {
        window: dom, document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement, Element: dom.Element,
        Event: dom.Event, CustomEvent: dom.CustomEvent,
        Node: dom.Node, localStorage: dom.localStorage, sessionStorage: dom.sessionStorage,
        getComputedStyle: dom.getComputedStyle.bind(dom), ResizeObserver: dom.ResizeObserver, MutationObserver: dom.MutationObserver,
        requestAnimationFrame, cancelAnimationFrame, CSS: { escape: (value: string) => value }, IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = Object.keys(values).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
    for (const [name, value] of Object.entries(values)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = () => new Promise(() => {});
    const ui = useUIStore.getState();
    const previousUi = { keepStepNotes: ui.keepStepNotes, expandAllSteps: ui.expandAllSteps, showReasoningTraces: ui.showReasoningTraces, stickyUserHeader: ui.stickyUserHeader };
    const previousGuests = useGuestsStore.getState().guests;
    useUIStore.setState({ keepStepNotes: false, expandAllSteps: false, showReasoningTraces: true, stickyUserHeader: false });
    useGuestsStore.setState({ guests: [extension] });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    flush = async () => {
        for (let round = 0; round < 5; round += 1) {
            await act(async () => {
                await new Promise<void>((resolve) => dom.setTimeout(resolve, 0));
                const pending = [...frames.values()];
                frames.clear();
                pending.forEach((callback) => callback(0));
            });
        }
    };
    restore = async () => {
        await act(async () => root.unmount());
        useUIStore.setState(previousUi);
        useGuestsStore.setState({ guests: previousGuests });
        globalThis.fetch = originalFetch;
        for (const [name, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else Reflect.deleteProperty(globalThis, name);
        }
        await dom.happyDOM.close();
    };
});

afterEach(() => restore());

const unavailable = (): never => { throw new Error('The transcript must not call runtime APIs'); };
const runtime: RuntimeAPIs = {
    runtime: { platform: 'web', isDesktop: false, isVSCode: false },
    get terminal() { return unavailable(); }, get git() { return unavailable(); },
    get files() { return unavailable(); }, get settings() { return unavailable(); },
    get permissions() { return unavailable(); }, get notifications() { return unavailable(); },
    get sourceControl() { return unavailable(); },
};
const sdk = OpenCode.make({ baseUrl: 'https://timeline.test', fetch: () => new Promise<Response>(() => {}) });

const show = async (messages: ChatMessageEntry[]) => {
    await act(async () => {
        root.render(
            <RuntimeAPIContext.Provider value={runtime}>
                <ThemeSystemProvider>
                    <SyncProvider sdk={sdk} directory="/repo">
                        <I18nProvider>
                            <ChatColumnSessionContext.Provider value={{ sessionId: SESSION, directory: '/repo' }}>
                                <MessageList ref={ref} sessionKey={SESSION} messages={messages} isLoadingOlder={false} />
                            </ChatColumnSessionContext.Provider>
                        </I18nProvider>
                    </SyncProvider>
                </ThemeSystemProvider>
            </RuntimeAPIContext.Provider>,
        );
    });
    await flush();
};

const notices = () => [...host.querySelectorAll<HTMLElement>('[data-guest-message]')];
const bubbles = () => [...host.querySelectorAll<HTMLElement>('[data-user-message-bubble]')].map((bubble) => bubble.textContent ?? '');
const fold = () => host.querySelector<HTMLElement>(`[data-live-turn-activity="${noticeId}"]`);
const head = () => host.querySelector<HTMLElement>(`#turn-${noticeId}`);
const toggleFold = () => act(async () => fold()?.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click());
// Rows sit in normal flow in reading order, so document order is the order a reader sees.
const isAfter = (later: Element | null | undefined, earlier: Element | null | undefined): boolean => (
    Boolean(later && earlier && earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING)
);

test('a plugin message an extension claims is a step of its turn\'s fold, drawn once and only there', async () => {
    await show([...prompt, ...noticeTurnOf()]);
    // Closed: the notice is nowhere, its turn is still a turn, and the prompt keeps its bubble.
    expect(notices()).toHaveLength(0);
    expect(host.textContent).not.toContain('Background task DONE');
    expect(bubbles()).toEqual(['Find the middleware.']);
    expect(head()).not.toBeNull();
    expect(fold()).not.toBeNull();
    expect(host.textContent).toContain('It lives in auth.ts.');

    await toggleFold();
    await flush();
    expect(notices()).toHaveLength(1);
    const notice = notices()[0];
    expect(notice?.id).toBe(`message-${noticeId}`);
    expect(notice?.textContent).toContain('Background task DONE');
    expect(notice?.textContent).toContain('Find the auth middleware');
    expect(head()?.contains(notice ?? null)).toBe(false);
    // In the order it was sent: under the fold's header, above the step that answered it.
    expect(notice?.closest('[data-row-key]')?.getAttribute('data-row-key')).toBe(`step:${noticeId}`);
    expect(isAfter(notice, fold())).toBe(true);
    expect(isAfter(host.querySelector(`[data-message-id="${noticeId}-step"]`), notice)).toBe(true);

    await toggleFold();
    await flush();
    expect(notices()).toHaveLength(0);
});

test('keeping step notes keeps what the agent wrote in view and the plugin message in the fold', async () => {
    useUIStore.setState({ keepStepNotes: true });
    await show([...prompt, ...noticeTurnOf()]);
    expect(host.textContent).toContain('Reading the result first.');
    expect(host.textContent).toContain('It lives in auth.ts.');
    expect(notices()).toHaveLength(0);
    expect(host.textContent).not.toContain('Background task DONE');
});

test('the notice follows the extension: a bubble while it is paused, a step again once it is back', async () => {
    await show([...prompt, ...noticeTurnOf()]);
    expect(bubbles()).toHaveLength(1);

    await act(async () => useGuestsStore.setState({ guests: [{ ...extension, enabled: false }] }));
    await flush();
    expect(notices()).toHaveLength(0);
    expect(bubbles()).toHaveLength(2);
    expect(head()?.textContent).toContain('[TASK DONE]');

    await act(async () => useGuestsStore.setState({ guests: [extension] }));
    await flush();
    expect(notices()).toHaveLength(0);
    expect(bubbles()).toEqual(['Find the middleware.']);
    expect(head()?.textContent).toBe('');
});

test('with every step open the notice is the first row of its opened fold', async () => {
    useUIStore.setState({ expandAllSteps: true });
    await show([...prompt, ...noticeTurnOf()]);
    expect(notices()).toHaveLength(1);
    expect(head()?.contains(notices()[0] ?? null)).toBe(false);
    expect(notices()[0]?.closest('[data-row-key]')?.getAttribute('data-row-key')).toBe(`step:${noticeId}`);
    expect(isAfter(notices()[0], fold())).toBe(true);
});

test('a notice still waiting for its reply shows once, as the live row under its own fold', async () => {
    await show([...prompt, user(noticeId, NOTICE, 10)]);
    expect(notices()).toHaveLength(1);
    expect(isAfter(notices()[0], fold())).toBe(true);
    expect(head()?.contains(notices()[0] ?? null)).toBe(false);
    expect(bubbles()).toEqual(['Find the middleware.']);
});

test('going to a folded notice opens its fold', async () => {
    await show([...prompt, ...noticeTurnOf()]);
    expect(notices()).toHaveLength(0);
    await act(async () => { ref.current?.scrollToMessageId(noticeId); });
    await flush();
    expect(notices()).toHaveLength(1);
    expect(notices()[0]?.id).toBe(`message-${noticeId}`);
});
