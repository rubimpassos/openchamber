import { afterAll, expect, jest, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { IntegrationInfo } from '@opencode/client';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage,
  Node: browser.Node, Element: browser.Element, HTMLElement: browser.HTMLElement,
  HTMLInputElement: browser.HTMLInputElement, HTMLTextAreaElement: browser.HTMLTextAreaElement,
  Event: browser.Event, FocusEvent: browser.FocusEvent, CustomEvent: browser.CustomEvent,
  MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
});
const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ home: '/test' }));
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
const { opencodeClient } = await import('@/lib/opencode/client');
const { useMcpConfigStore } = await import('@/stores/useMcpConfigStore');
const { useMcpStore } = await import('@/stores/useMcpStore');
const { McpPage } = await import('./McpPage');
const { chooseServerAction, openServerActions } = await import('./mcpPage.fixture');

const oauthIntegration: IntegrationInfo = {
  id: 'mcp_0123456789abcdef',
  name: 'gmail',
  metadata: { source: 'mcp' },
  methods: [{ id: 'mcp_0123456789abcdef', type: 'oauth', label: 'gmail' }],
  connections: [],
};
const sdk = opencodeClient.getSdkClient();
const scoped = spyOn(opencodeClient, 'getScopedSdkClient').mockImplementation(() => sdk);
let integrations: IntegrationInfo[] = [];
const list = spyOn(sdk.integration, 'list').mockImplementation(async () => ({ location: { directory: '/test' }, data: integrations }));

let root: ReturnType<typeof createRoot> | null = null;
afterAll(async () => {
  await act(async () => root?.unmount());
  list.mockRestore();
  scoped.mockRestore();
  fetchSpy.mockRestore();
  browser.close();
});

/** Renders the page for a connected `gmail` server and returns its button labels. */
const renderConnectedServer = async (
  withOAuth: boolean,
  methods = oauthIntegration.methods,
): Promise<string[]> => {
  // Leaving the page clears the selection, so the previous page goes first.
  await act(async () => root?.unmount());
  integrations = withOAuth ? [{ ...oauthIntegration, methods }] : [];
  const statuses = { gmail: { name: 'gmail', status: { status: 'connected' as const } } };
  useMcpStore.setState({ refresh: async () => {}, getStatusForDirectory: () => statuses });
  useMcpConfigStore.setState({
    selectedMcpName: 'gmail',
    serversByDirectory: { __default__: [{ name: 'gmail', type: 'remote', url: 'https://gmailmcp.googleapis.com/mcp/v1' }] },
    getMcpByName: () => useMcpConfigStore.getState().serversByDirectory.__default__?.[0] ?? null,
  });
  const container = document.createElement('div');
  document.body.replaceChildren(container);
  root = createRoot(container);
  const page = root;
  await act(async () => { page.render(<ThemeSystemProvider><I18nProvider><McpPage /></I18nProvider></ThemeSystemProvider>); });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  return [...container.querySelectorAll('button')].map((button) => button.textContent?.trim() ?? '');
};

const actions = async () => (await openServerActions(document, 'gmail')).map((item) => item.textContent);
const authorize = () => chooseServerAction(document, 'gmail', 'Authorize');

test('a connected server asks for nothing and keeps Authorize and Disconnect in its menu', async () => {
  const buttons = await renderConnectedServer(true);
  expect(buttons).not.toContain('Connect');
  expect(await actions()).toEqual(['Test connection', 'Authorize', 'Disconnect', 'Delete']);
});

test('a connected server without a browser sign-in keeps its plain actions', async () => {
  await renderConnectedServer(false);
  expect(await actions()).toEqual(['Test connection', 'Disconnect', 'Delete']);
});

test('Authorize opens the sign-in on the connected server', async () => {
  await renderConnectedServer(true);
  // The OAuth start fails against the offline test runtime; the flow renders
  // that failure as state, which is what proves the sign-in mounted.
  const connect = spyOn(sdk.integration.oauth, 'connect').mockImplementation(async () => {
    throw new Error('offline test runtime');
  });
  try {
    await authorize();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(connect.mock.calls).toHaveLength(1);
  } finally {
    connect.mockRestore();
  }
});

test('Authorize keeps each OAuth method reachable when there is more than one', async () => {
  await renderConnectedServer(true, [
    { id: 'personal', type: 'oauth', label: 'Personal account' },
    { id: 'work', type: 'oauth', label: 'Work account' },
  ]);
  const connect = spyOn(sdk.integration.oauth, 'connect').mockImplementation(async () => {
    throw new Error('offline test runtime');
  });
  try {
    await authorize();
    expect(connect.mock.calls).toHaveLength(0);
    expect(document.body.textContent).toContain('Personal account');
    expect(document.body.textContent).toContain('Work account');
    const starts = [...document.body.querySelectorAll('button')].filter(
      (button) => button.textContent?.trim() === 'Connect',
    );
    expect(starts).toHaveLength(2);
    await act(async () => { starts[0]!.click(); });
    expect(connect.mock.calls).toEqual([[{ integrationID: oauthIntegration.id, methodID: 'personal' }]]);
    await act(async () => { starts[1]!.click(); });
    expect(connect.mock.calls).toEqual([
      [{ integrationID: oauthIntegration.id, methodID: 'personal' }],
      [{ integrationID: oauthIntegration.id, methodID: 'work' }],
    ]);
  } finally {
    connect.mockRestore();
  }
});

test('Authorize survives needs_auth while browser sign-in is pending and reconnects', async () => {
  await renderConnectedServer(true);
  const time = { created: 1, expires: 2 };
  let startPoll!: () => void;
  const pollStarted = new Promise<void>((resolve) => { startPoll = resolve; });
  let finishPoll!: (result: Awaited<ReturnType<typeof sdk.integration.oauth.status>>) => void;
  const pollResult = new Promise<Awaited<ReturnType<typeof sdk.integration.oauth.status>>>((resolve) => {
    finishPoll = resolve;
  });
  const connect = spyOn(sdk.integration.oauth, 'connect').mockImplementation(async () => ({
    location: { directory: '/test' },
    data: { attemptID: 'pending-authorization', mode: 'auto', url: '', instructions: 'Finish signing in', time },
  }));
  const status = spyOn(sdk.integration.oauth, 'status').mockImplementation(() => {
    startPoll();
    return pollResult;
  });
  const cancel = spyOn(sdk.integration.oauth, 'cancel').mockImplementation(async () => {});
  const reconnect = spyOn(useMcpStore.getState(), 'connect').mockImplementation(async () => {});
  try {
    await authorize();
    await act(async () => { await pollStarted; });
    const needsAuth = { gmail: { name: 'gmail', status: { status: 'needs_auth' as const, error: 'Authorization required' } } };
    await act(async () => {
      useMcpStore.setState({
        getStatusForDirectory: () => needsAuth,
      });
    });
    expect(cancel.mock.calls).toHaveLength(0);
    expect(connect.mock.calls).toHaveLength(1);
    await act(async () => {
      finishPoll({ location: { directory: '/test' }, data: { status: 'complete', time } });
    });
    expect(reconnect.mock.calls).toEqual([['gmail', null]]);
    expect(cancel.mock.calls).toHaveLength(0);
  } finally {
    finishPoll({ location: { directory: '/test' }, data: { status: 'complete', time } });
    await act(async () => root?.unmount());
    root = null;
    reconnect.mockRestore();
    cancel.mockRestore();
    status.mockRestore();
    connect.mockRestore();
  }
});

test('a sign-in started on needs_auth survives the server reconnecting as pending', async () => {
  await renderConnectedServer(true);
  const needsAuth = { gmail: { name: 'gmail', status: { status: 'needs_auth' as const, error: 'Authorization required' } } };
  await act(async () => { useMcpStore.setState({ getStatusForDirectory: () => needsAuth }); });
  const time = { created: 1, expires: 2 };
  let finishStart!: (result: Awaited<ReturnType<typeof sdk.integration.oauth.connect>>) => void;
  const startResult = new Promise<Awaited<ReturnType<typeof sdk.integration.oauth.connect>>>((resolve) => {
    finishStart = resolve;
  });
  const connect = spyOn(sdk.integration.oauth, 'connect').mockImplementation(() => startResult);
  const status = spyOn(sdk.integration.oauth, 'status').mockImplementation(async () => ({
    location: { directory: '/test' },
    data: { status: 'pending', time },
  }));
  const cancel = spyOn(sdk.integration.oauth, 'cancel').mockImplementation(async () => {});
  try {
    const start = [...document.body.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Sign in',
    );
    if (!start) throw new Error('sign-in button missing');
    await act(async () => { start.click(); });
    // Starting from another machine writes the redirect, and OpenCode reconnects the server.
    const pending = { gmail: { name: 'gmail', status: { status: 'pending' as const } } };
    await act(async () => { useMcpStore.setState({ getStatusForDirectory: () => pending }); });
    await act(async () => {
      finishStart({
        location: { directory: '/test' },
        data: { attemptID: 'remote-attempt', mode: 'auto', url: '', instructions: 'Finish signing in', time },
      });
    });
    expect(cancel.mock.calls).toHaveLength(0);
    expect(document.body.textContent).toContain('Waiting for authorization');
  } finally {
    await act(async () => root?.unmount());
    root = null;
    cancel.mockRestore();
    status.mockRestore();
    connect.mockRestore();
  }
});

const pasteField = () => document.querySelector('input[aria-label="Paste the address from the browser"]');

for (const [place, url, returns] of [
  ['OpenCode on this machine', 'https://signin.test/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A38133%2Fcallback', true],
  ['OpenCode on another machine', 'https://signin.test/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A38133%2Fcallback', false],
  ['OpenChamber at its own address', 'https://signin.test/authorize?redirect_uri=https%3A%2F%2Fchamber.test%2Fapi%2Fmcp%2Foauth%2Fgmail%2Fcallback', true],
] as const) {
  test(`a sign-in that returns to ${place} ${returns ? 'waits for it' : 'asks for the address'}`, async () => {
    // Given
    await renderConnectedServer(true);
    browser.happyDOM.setURL(returns ? 'http://localhost/' : 'https://chamber.test/');
    const oauthPath = `/api/integration/${oauthIntegration.id}/connect/oauth`;
    fetchSpy.mockImplementation(async (input) => {
      const path = new URL(input instanceof Request ? input.url : String(input), 'http://localhost').pathname;
      return path === oauthPath
        ? Response.json({ location: { directory: '/test' }, data: { attemptID: 'attempt', mode: 'auto', url, instructions: 'Authorize gmail in your browser.', time: { created: 1, expires: 2 }, paste: true } })
        : Response.json({ home: '/test' });
    });
    try {
      // When
      await authorize();
      // Then the page asks only where nothing receives the browser, and never repeats the server's own words.
      expect(pasteField() !== null).toBe(!returns);
      expect(document.body.textContent).not.toContain('Authorize gmail in your browser.');
      if (!returns) return;
      const ask = [...document.querySelectorAll('button')].find((button) => button.textContent === 'The tab did not return?');
      await act(async () => { ask?.click(); });
      expect(pasteField()).not.toBeNull();
    } finally {
      await act(async () => root?.unmount());
      root = null;
      browser.happyDOM.setURL('http://localhost/');
      fetchSpy.mockImplementation(async () => Response.json({ home: '/test' }));
    }
  });
}

test('a dropped OAuth status read leaves the paste field until the server ends the attempt', async () => {
  await renderConnectedServer(true);
  const oauthPath = `/api/integration/${oauthIntegration.id}/connect/oauth`;
  const location = { directory: '/test' };
  const time = { created: 1, expires: 2 };
  let disconnected = true;
  fetchSpy.mockImplementation(async (input) => {
    const path = new URL(input instanceof Request ? input.url : String(input), 'http://localhost').pathname;
    if (path === oauthPath) {
      return Response.json({ location, data: {
        attemptID: 'paste-attempt', mode: 'auto', url: '', instructions: 'Finish signing in', time, paste: true,
      } });
    }
    if (path === `${oauthPath}/paste-attempt`) {
      if (disconnected) throw new Error('relay tunnel reset: relay socket closed (code 1006)');
      return Response.json({ _tag: 'IntegrationAttemptNotFoundError', message: 'OAuth attempt not found' }, { status: 404 });
    }
    return Response.json({ home: '/test' });
  });
  jest.useFakeTimers();
  try {
    await authorize();
    expect(pasteField()).not.toBeNull();

    await act(async () => { jest.advanceTimersByTime(1500); });
    expect(pasteField()).not.toBeNull();
    expect(document.body.textContent).not.toContain('relay tunnel reset');

    disconnected = false;
    await act(async () => { jest.advanceTimersByTime(3000); });
    expect(pasteField()).toBeNull();
    expect(document.body.textContent).toContain('OAuth attempt not found');
  } finally {
    await act(async () => root?.unmount());
    root = null;
    jest.useRealTimers();
    fetchSpy.mockImplementation(async () => Response.json({ home: '/test' }));
  }
});
