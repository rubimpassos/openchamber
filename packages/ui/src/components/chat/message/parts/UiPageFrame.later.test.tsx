import { afterEach, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { Window } from 'happy-dom';

import type { RenderedPageAsk } from '@/lib/opencode/tools';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
  navigator: browser.navigator,
  localStorage: browser.localStorage,
  sessionStorage: browser.sessionStorage,
  // The stores this graph loads read their settings at import; no runtime answers here.
  fetch: Object.assign(() => new Promise<Response>(() => {}), globalThis.fetch),
  Node: browser.Node,
  Element: browser.Element,
  HTMLElement: browser.HTMLElement,
  Event: browser.Event,
  MutationObserver: browser.MutationObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  IS_REACT_ACT_ENVIRONMENT: true,
});

type SentAnswer = { sessionId: string; callId: string; notDrawn?: string[]; drawn?: boolean };
const answers: SentAnswer[] = [];
const revealed: (string | undefined)[] = [];
mock.module('@/components/ui', () => ({ toast: { error: () => undefined } }));
mock.module('@/lib/renderPageAnswer', () => ({
  answerRenderedPage: async (answer: SentAnswer) => {
    answers.push(answer);
  },
}));
mock.module('@/components/chat/lib/scroll/timelineScrollIntent', () => ({
  dispatchPageWaiting: (block: HTMLElement | null) => revealed.push(block?.dataset.waitingPage),
}));

const { useGuestsStore } = await import('@/lib/guests/store');

// The block renderer as far as these tests need it: a program naming an
// extension component parses only once the catalog is in, and it reports the
// parser's errors from an effect, as UiBlock does.
function FakeUiBlock({ source, onNotDrawn, onDrawn }: { source: string; onNotDrawn?: (errors: string[]) => void; onDrawn?: () => void }) {
  const catalogReady = useGuestsStore((state) => state.status === 'ready');
  const errors = React.useMemo(() => {
    if (source.includes('Bogus')) return ['Bogus: Unknown component'];
    return source.includes('DeskChart') && !catalogReady ? ['DeskChart: Unknown component'] : null;
  }, [catalogReady, source]);
  React.useEffect(() => {
    if (errors) onNotDrawn?.(errors);
  }, [errors, onNotDrawn]);
  React.useEffect(() => {
    if (!errors && catalogReady) onDrawn?.();
  }, [catalogReady, errors, onDrawn]);
  return <div>{source}</div>;
}
mock.module('../../uiBlocks/useUiBlockComponent', () => ({ useUiBlockComponent: () => FakeUiBlock }));

const { createRoot } = await import('react-dom/client');
const { UiPageFrame } = await import('./UiPageFrame');
const { I18nProvider } = await import('@/lib/i18n');
type RenderedPageOrigin = React.ComponentProps<typeof UiPageFrame>['origin'];

const origin = (callId: string): RenderedPageOrigin => ({
  sessionId: 'ses-1', callId, partId: `part-${callId}`, messageId: 'msg-1',
});

const LATER: RenderedPageAsk = { kind: 'waiting', later: true };
const WAITING: RenderedPageAsk = { kind: 'waiting' };
const setCatalog = (status: 'loading' | 'ready') => {
  useGuestsStore.setState({ status });
};

const mount = async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = (node: React.ReactNode) => act(async () => root.render(<I18nProvider>{node}</I18nProvider>));
  return {
    container,
    render,
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
};

afterEach(() => {
  answers.length = 0;
  revealed.length = 0;
});

test('a later page restored before the extension catalog is not reported as undrawable', async () => {
  setCatalog('loading');
  const view = await mount();
  try {
    // The later pages' snapshot lands first: the program names an extension component nobody knows yet.
    await view.render(<UiPageFrame origin={origin('call-1')} source="root = DeskChart()" ask={LATER} />);
    expect(answers).toEqual([]);
    await act(async () => setCatalog('ready'));
    expect(answers).toEqual([]);
  } finally {
    await view.unmount();
  }
});

test('a later page that cannot be drawn reports it once the catalog is in', async () => {
  setCatalog('loading');
  const view = await mount();
  try {
    await view.render(<UiPageFrame origin={origin('call-1')} source="root = Bogus()" ask={LATER} />);
    expect(answers).toEqual([]);
    await act(async () => setCatalog('ready'));
    expect(answers).toEqual([{ sessionId: 'ses-1', callId: 'call-1', notDrawn: ['Bogus: Unknown component'] }]);
  } finally {
    await view.unmount();
  }
});

const DRAWING: RenderedPageAsk = { kind: 'drawing' };

test('a drawing page that parses acknowledges the draw', async () => {
  setCatalog('ready');
  const view = await mount();
  try {
    await view.render(<UiPageFrame origin={origin('call-draw')} source="root = Text()" ask={DRAWING} />);
    expect(answers).toEqual([{ sessionId: 'ses-1', callId: 'call-draw', drawn: true }]);
  } finally {
    await view.unmount();
  }
});

test('a drawing page that cannot be drawn reports the parser errors', async () => {
  setCatalog('ready');
  const view = await mount();
  try {
    await view.render(<UiPageFrame origin={origin('call-draw')} source="root = Bogus()" ask={DRAWING} />);
    expect(answers).toEqual([{ sessionId: 'ses-1', callId: 'call-draw', notDrawn: ['Bogus: Unknown component'] }]);
  } finally {
    await view.unmount();
  }
});

test('VS Code shows a drawing page without reporting the draw, since nothing there takes the report', async () => {
  setCatalog('ready');
  Object.assign(browser, { __VSCODE_CONFIG__: {} });
  const view = await mount();
  try {
    await view.render(<UiPageFrame origin={origin('call-draw')} source="root = Text()" ask={DRAWING} />);
    await view.render(<UiPageFrame key="invalid" origin={origin('call-invalid')} source="root = Bogus()" ask={DRAWING} />);
    expect(view.container.textContent).toContain('root = Bogus()');
    expect(answers).toEqual([]);
  } finally {
    Reflect.deleteProperty(browser, '__VSCODE_CONFIG__');
    await view.unmount();
  }
});

test('an older later page never stands in for a page the turn waits on', async () => {
  setCatalog('ready');
  const view = await mount();
  try {
    await view.render(
      <>
        <UiPageFrame origin={origin('call-later')} source="root = Text()" ask={LATER} />
        <UiPageFrame origin={origin('call-wait')} source="root = Text()" ask={WAITING} />
      </>,
    );
    // What a toast's "Open session" looks for (useChatTimelineScroll) and what the chat brings into view.
    expect(view.container.querySelector<HTMLElement>('[data-waiting-page]')?.dataset.waitingPage).toBe('part-call-wait');
    expect(view.container.querySelectorAll('[data-waiting-page]')).toHaveLength(1);
    expect(revealed).toEqual(['part-call-wait']);
  } finally {
    await view.unmount();
  }
});

test('a read-only page reports nothing about a call that still waits', async () => {
  setCatalog('ready');
  const view = await mount();
  try {
    // Given a waiting page this client cannot draw, shown where it may only be read.
    await view.render(<UiPageFrame origin={origin('call-1')} source="root = Bogus()" ask={WAITING} readOnly />);

    // Then the wait is left to the conversation: no report closes it and nothing is brought into view.
    expect(answers).toEqual([]);
    expect(view.container.querySelector('[data-waiting-page]')).toBeNull();
    expect(view.container.querySelector('[data-html-render-status="waiting"]')).not.toBeNull();
  } finally {
    await view.unmount();
  }
});

test('an answer the agent has not got yet is marked under the page', async () => {
  setCatalog('ready');
  const view = await mount();
  try {
    await view.render(<UiPageFrame origin={origin('call-1')} source="root = Text()" ask={{ kind: 'answered', summary: 'Red', data: null, undelivered: true }} />);
    const summary = () => view.container.querySelector('[data-html-render-status="answered"] .truncate')?.textContent ?? '';
    expect(summary()).toContain('Red');
    // Its own element beside the summary, which alone is cut when the line is too narrow.
    const warning = view.container.querySelector<HTMLElement>('[data-html-render-undelivered]');
    expect(warning).not.toBeNull();
    expect(warning?.closest('.truncate')).toBeNull();
    expect(warning?.className).toContain('shrink-0');
    const answered = summary();
    await view.render(<UiPageFrame origin={origin('call-1')} source="root = Text()" ask={{ kind: 'answered', summary: 'Red', data: null }} />);
    expect(summary()).toBe(answered);
    expect(view.container.querySelector('[data-html-render-undelivered]')).toBeNull();
  } finally {
    await view.unmount();
  }
});
