import { afterAll, afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import { Element as HappyElement, HTMLElement, Window } from 'happy-dom';
import type { IntegrationInfo } from '@opencode/client';

/** A card or button found by text, narrowed to happy-dom's clickable element. */
const findClickable = (elements: HappyElement[], text: string): HTMLElement | undefined =>
  elements.find((element): element is HTMLElement =>
    element instanceof HTMLElement && Boolean(element.textContent?.includes(text)));
const browser = new Window({ url: 'http://localhost' });
let root: Root;
const descriptors = new Map<string, PropertyDescriptor | undefined>();
// React DOM detects input-event support when imported, so install the DOM first.
for (const [key, value] of Object.entries({
  window: browser,
  document: browser.document, Event: browser.Event, CustomEvent: browser.CustomEvent,
  navigator: browser.navigator,
  localStorage: browser.localStorage,
  Element: browser.Element,
  HTMLElement: browser.HTMLElement,
  Node: browser.Node,
  MutationObserver: browser.MutationObserver,
  IS_REACT_ACT_ENVIRONMENT: true,
  // happy-dom has no animation frame; base-ui's Collapsible mounts one per panel.
  requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0),
  cancelAnimationFrame: (handle: number) => clearTimeout(handle),
  getComputedStyle: browser.getComputedStyle.bind(browser),
})) {
  descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { value, configurable: true });
}
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
const { useUIStore } = await import('@/stores/useUIStore');
const { useMcpConfigStore } = await import('@/stores/useMcpConfigStore');
const { useMcpStore } = await import('@/stores/useMcpStore');
const { usePluginsStore } = await import('@/stores/usePluginsStore');
const { useSkillsStore } = await import('@/stores/useSkillsStore');
const { useDirectoryStore } = await import('@/stores/useDirectoryStore');
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { opencodeClient } = await import('@/lib/opencode/client');
const { toast } = await import('@/components/ui');
const { definitionFromForm, emptyProtectedForm } = await import('@/components/sections/mcp/protectedMcpForm');
const { IntegrationsCatalogView } = await import('./IntegrationsCatalogView');
const initialUI = useUIStore.getState();
const initialMcpConfig = useMcpConfigStore.getState();
const initialMcp = useMcpStore.getState();
const initialPlugins = usePluginsStore.getState();
const initialSkills = useSkillsStore.getState();
const initialProjects = useProjectsStore.getState();
const initialDirectory = useDirectoryStore.getState();
/** Answers the protected MCP routes. Without one, the host has no protected service. */
let protectedRoute: ((request: Request) => Response | Promise<Response>) | null;
const fetchSpy = spyOn(globalThis, 'fetch');

beforeEach(() => {
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  useUIStore.setState({ isIntegrationsCatalogOpen: true });
  protectedRoute = null;
  fetchSpy.mockReset();
  fetchSpy.mockImplementation(async (input, init) => {
    const request = new Request(input instanceof Request ? input : new URL(String(input), 'http://localhost'), init);
    if (!new URL(request.url).pathname.startsWith('/api/protected-mcp/')) return Response.json({});
    return protectedRoute ? protectedRoute(request) : new Response(null, { status: 501 });
  });
  // The page's mount effect refreshes each store; keep the test offline.
  useMcpConfigStore.setState({
    loadMcpConfigs: async () => true,
    createMcp: async () => ({ ok: true }),
    deleteMcp: async () => ({ ok: true }),
  });
  useMcpStore.setState({
    refresh: async () => undefined,
    connect: async () => undefined,
  });
  usePluginsStore.setState({
    loadPlugins: async () => true,
    loadRegistryInfo: async () => true,
    createEntry: async () => ({ ok: true }),
    deleteEntry: async () => ({ ok: true }),
  });
  useSkillsStore.setState({
    loadSkills: async () => true,
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  useUIStore.setState(initialUI);
  useMcpConfigStore.setState(initialMcpConfig);
  useMcpStore.setState(initialMcp);
  usePluginsStore.setState(initialPlugins);
  useSkillsStore.setState(initialSkills);
  useProjectsStore.setState(initialProjects);
  useDirectoryStore.setState(initialDirectory);
  document.body.replaceChildren();
});

afterAll(async () => {
  fetchSpy.mockRestore();
  await browser.happyDOM.close();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, { value: descriptor, configurable: true });
    else Reflect.deleteProperty(globalThis, key);
  }
});
const settleUntil = async (ready: () => boolean) => {
  for (let turn = 0; turn < 100 && !ready(); turn += 1) await act(async () => {});
};
const openAdvanced = async () => {
  const advanced = findClickable([...browser.document.body.querySelectorAll('main button')], 'Advanced');
  if (!advanced) throw new Error('Advanced missing');
  await act(async () => advanced.click());
};
test('the catalog lists entries, filters by category and opens a detail page on click', async () => {
  useMcpConfigStore.setState({
    serversByDirectory: { __default__: [{
      name: 'linear',
      type: 'remote',
      url: 'https://mcp.linear.app/mcp',
      scope: 'user',
    }] },
  });
  await act(async () => root.render(<ThemeSystemProvider><I18nProvider><IntegrationsCatalogView /></I18nProvider></ThemeSystemProvider>));
  const body = browser.document.body;

  expect(body.textContent?.includes('Linear')).toBe(true);
  expect(body.textContent?.includes('Playwright')).toBe(true);
  expect(body.textContent?.includes('Slack')).toBe(false);

  // Clicking a card opens that integration's detail page.
  const linearCard = findClickable([...body.querySelectorAll('[role="button"], button')], 'Linear');
  if (!linearCard) throw new Error('Linear card missing');
  await act(async () => linearCard.click());
  expect(body.textContent?.includes('Connect Linear so the agent can read your issues')).toBe(true);
  expect(body.textContent?.includes('Playwright')).toBe(false);

  // The detail breadcrumb returns to the grid.
  const back = findClickable([...body.querySelectorAll('nav button')], 'Integrations');
  if (!back) throw new Error('Back button missing');
  await act(async () => back.click());
  expect(body.textContent?.includes('Playwright')).toBe(true);
});

test('the category filter narrows the grid', async () => {
    await act(async () => root.render(<ThemeSystemProvider><I18nProvider><IntegrationsCatalogView /></I18nProvider></ThemeSystemProvider>));
    const body = browser.document.body;
    const codeChip = [...body.querySelectorAll('button')].find((button) => button.textContent?.startsWith('Code'));
    if (!codeChip) throw new Error('Category chip missing');
    await act(async () => codeChip.click());
    expect(body.textContent?.includes('GitHub')).toBe(true);
    expect(body.textContent?.includes('Playwright')).toBe(false);
  });

test('the rail lists installed integrations and opens one', async () => {
  useMcpConfigStore.setState({
    serversByDirectory: { __default__: [{
      name: 'atlassian',
      type: 'remote',
      url: 'https://mcp.atlassian.com/v2/mcp',
      scope: 'user',
    }] },
  });
  await act(async () => root.render(<ThemeSystemProvider><I18nProvider><IntegrationsCatalogView /></I18nProvider></ThemeSystemProvider>));
  const body = browser.document.body;
  const rail = body.querySelector('aside');
  if (!rail) throw new Error('Rail missing');
  expect(rail.textContent?.includes('Installed1')).toBe(true);
  expect(rail.textContent?.includes('Linear')).toBe(false);

  const atlassian = [...rail.querySelectorAll('button')].find((button) => button.textContent?.includes('Atlassian'));
  if (!atlassian) throw new Error('Installed entry missing');
  await act(async () => atlassian.click());
  expect(body.querySelector('main h1')?.textContent).toBe('Atlassian');
  expect(body.querySelector('main')?.textContent?.includes('Advanced')).toBe(true);
});

test('the catalog flag follows the mutually exclusive full-page surface contract', () => {
  const store = useUIStore.getState();
  store.setIntegrationsCatalogOpen(true);
  expect(useUIStore.getState().isIntegrationsCatalogOpen).toBe(true);

  // Opening another surface closes the catalog.
  useUIStore.getState().setArchivePageOpen(true);
  expect(useUIStore.getState().isIntegrationsCatalogOpen).toBe(false);
  expect(useUIStore.getState().isArchivePageOpen).toBe(true);

  // Opening the catalog closes the archive.
  useUIStore.getState().setIntegrationsCatalogOpen(true);
  expect(useUIStore.getState().isArchivePageOpen).toBe(false);
  expect(useUIStore.getState().isIntegrationsCatalogOpen).toBe(true);

  // Selecting a session closes every full-page surface.
  useUIStore.getState().closeMainSurfaces();
  expect(useUIStore.getState().isIntegrationsCatalogOpen).toBe(false);

  // Closing the catalog leaves the other surfaces untouched.
  useUIStore.getState().setIntegrationsCatalogOpen(true);
  useUIStore.getState().setIntegrationsCatalogOpen(false);
  expect(useUIStore.getState().isIntegrationsCatalogOpen).toBe(false);
  expect(useUIStore.getState().isUsageStatsPageOpen).toBe(false);
});

test('a needs-auth server shows the sign-in state on its detail page', async () => {
  useMcpConfigStore.setState({
    serversByDirectory: { __default__: [{
      name: 'linear',
      type: 'remote',
      url: 'https://mcp.linear.app/mcp',
      scope: 'user',
    }] },
  });
  useMcpStore.setState({
    byDirectory: { [useDirectoryStore.getState().currentDirectory || '__global__']: { linear: { name: 'linear', status: { status: 'needs_auth', error: 'Authorization required' } } } },
  });
  await act(async () => root.render(<ThemeSystemProvider><I18nProvider><IntegrationsCatalogView /></I18nProvider></ThemeSystemProvider>));
  expect(browser.document.body.querySelector('aside [aria-label="Needs sign-in"]')).not.toBeNull();
  const linearCard = findClickable([...browser.document.body.querySelectorAll('[role="button"], button')], 'Linear');
  if (!linearCard) throw new Error('Linear card missing');
  await act(async () => linearCard.click());
  expect(browser.document.body.querySelector('main')?.textContent?.includes('Needs sign-in')).toBe(true);
});

test('a failed OAuth server offers a fresh sign-in on its detail page', async () => {
  // The service rejected the stored token: Connect would only retry it.
  const linearSignIn: IntegrationInfo = {
    id: 'mcp_0123456789abcdef',
    name: 'linear',
    metadata: { source: 'mcp' },
    methods: [{ id: 'mcp_0123456789abcdef', type: 'oauth', label: 'Sign in to Linear' }],
    connections: [],
  };
  const lists = [opencodeClient.getSdkClient(), opencodeClient.getScopedSdkClient(useDirectoryStore.getState().currentDirectory ?? '')]
    .map((client) => spyOn(client.integration, 'list').mockImplementation(async () => ({ location: { directory: '/repo' }, data: [linearSignIn] })));
  try {
    useMcpConfigStore.setState({
      serversByDirectory: { __default__: [{ name: 'linear', type: 'remote', url: 'https://mcp.linear.app/mcp', scope: 'user' }] },
    });
    useMcpStore.setState({
      byDirectory: { [useDirectoryStore.getState().currentDirectory || '__global__']: { linear: { name: 'linear', status: { status: 'failed', error: 'Token refresh was rejected (access_denied)' } } } },
    });
    await act(async () => root.render(<ThemeSystemProvider><I18nProvider><IntegrationsCatalogView /></I18nProvider></ThemeSystemProvider>));
    const linearCard = findClickable([...browser.document.body.querySelectorAll('[role="button"], button')], 'Linear');
    if (!linearCard) throw new Error('Linear card missing');
    await act(async () => linearCard.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(browser.document.body.textContent?.includes('Token refresh was rejected (access_denied)')).toBe(true);
    expect(browser.document.body.textContent?.includes('Sign in again')).toBe(true);
    expect(browser.document.body.textContent?.includes('Try again')).toBe(false);
  } finally {
    for (const list of lists) list.mockRestore();
  }
});

test('a connected OAuth server asks for nothing and keeps its sign-in under Advanced', async () => {
  // Connected does not prove user authorization: the tools may still wait on
  // the consent this sign-in collects.
  const linearSignIn: IntegrationInfo = {
    id: 'mcp_0123456789abcdef',
    name: 'linear',
    metadata: { source: 'mcp' },
    methods: [{ id: 'mcp_0123456789abcdef', type: 'oauth', label: 'Sign in to Linear' }],
    connections: [],
  };
  const lists = [opencodeClient.getSdkClient(), opencodeClient.getScopedSdkClient(useDirectoryStore.getState().currentDirectory ?? '')]
    .map((client) => spyOn(client.integration, 'list').mockImplementation(async () => ({ location: { directory: '/repo' }, data: [linearSignIn] })));
  try {
    useMcpConfigStore.setState({
      serversByDirectory: { __default__: [{ name: 'linear', type: 'remote', url: 'https://mcp.linear.app/mcp', scope: 'user' }] },
    });
    useMcpStore.setState({
      byDirectory: { [useDirectoryStore.getState().currentDirectory || '__global__']: { linear: { name: 'linear', status: { status: 'connected' } } } },
    });
    await act(async () => root.render(<ThemeSystemProvider><I18nProvider><IntegrationsCatalogView /></I18nProvider></ThemeSystemProvider>));
    const linearCard = findClickable([...browser.document.body.querySelectorAll('[role="button"], button')], 'Linear');
    if (!linearCard) throw new Error('Linear card missing');
    await act(async () => linearCard.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(browser.document.body.querySelector('main')?.textContent?.includes('Connected')).toBe(true);
    expect(browser.document.body.textContent?.includes('Sign in again')).toBe(false);
    await openAdvanced();
    await settleUntil(() => Boolean(browser.document.body.textContent?.includes('Sign in again')));
    expect(browser.document.body.textContent?.includes('Sign in again')).toBe(true);
  } finally {
    for (const list of lists) list.mockRestore();
  }
});

test('a started sign-in survives the server reconnecting as pending', async () => {
  // Starting from another machine writes the redirect, and OpenCode reconnects the server.
  const linearSignIn: IntegrationInfo = {
    id: 'mcp_0123456789abcdef',
    name: 'linear',
    metadata: { source: 'mcp' },
    methods: [{ id: 'mcp_0123456789abcdef', type: 'oauth', label: 'Sign in to Linear' }],
    connections: [],
  };
  const clients = [opencodeClient.getSdkClient(), opencodeClient.getScopedSdkClient(useDirectoryStore.getState().currentDirectory ?? '')];
  const lists = clients.map((client) => spyOn(client.integration, 'list')
    .mockImplementation(async () => ({ location: { directory: '/repo' }, data: [linearSignIn] })));
  const time = { created: 1, expires: 2 };
  let finishStart!: (result: Awaited<ReturnType<typeof clients[0]['integration']['oauth']['connect']>>) => void;
  const startResult = new Promise<Awaited<ReturnType<typeof clients[0]['integration']['oauth']['connect']>>>((resolve) => {
    finishStart = resolve;
  });
  const connects = clients.map((client) => spyOn(client.integration.oauth, 'connect').mockImplementation(() => startResult));
  const statuses = clients.map((client) => spyOn(client.integration.oauth, 'status')
    .mockImplementation(async () => ({ location: { directory: '/repo' }, data: { status: 'pending', time } })));
  const cancels = clients.map((client) => spyOn(client.integration.oauth, 'cancel').mockImplementation(async () => {}));
  const statusKey = useDirectoryStore.getState().currentDirectory || '__global__';
  try {
    useMcpConfigStore.setState({
      serversByDirectory: { __default__: [{ name: 'linear', type: 'remote', url: 'https://mcp.linear.app/mcp', scope: 'user' }] },
    });
    useMcpStore.setState({
      byDirectory: { [statusKey]: { linear: { name: 'linear', status: { status: 'needs_auth', error: 'Authorization required' } } } },
    });
    await act(async () => root.render(<ThemeSystemProvider><I18nProvider><IntegrationsCatalogView /></I18nProvider></ThemeSystemProvider>));
    const linearCard = findClickable([...browser.document.body.querySelectorAll('[role="button"], button')], 'Linear');
    if (!linearCard) throw new Error('Linear card missing');
    await act(async () => linearCard.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    const start = [...browser.document.body.querySelectorAll('button')]
      .find((button) => button.textContent?.trim() === 'Sign in');
    if (!(start instanceof HTMLElement)) throw new Error('Sign in button missing');
    await act(async () => start.click());
    await act(async () => {
      useMcpStore.setState({ byDirectory: { [statusKey]: { linear: { name: 'linear', status: { status: 'pending' } } } } });
    });
    await act(async () => {
      finishStart({
        location: { directory: '/repo' },
        data: { attemptID: 'remote-attempt', mode: 'auto', url: '', instructions: 'Finish signing in', time },
      });
    });
    expect(cancels.reduce((count, cancel) => count + cancel.mock.calls.length, 0)).toBe(0);
    expect(browser.document.body.textContent?.includes('Waiting for authorization')).toBe(true);
  } finally {
    for (const spy of [...lists, ...connects, ...statuses, ...cancels]) spy.mockRestore();
  }
});

test('installing an MCP integration neither restarts OpenCode nor reports a failed connection', async () => {
  // A restart stops every reply that is running, in every session. OpenCode
  // picks the new server up from the config file a moment later; until then it
  // answers a connect with "not found", which is not a failure.
  const created: string[] = [];
  useMcpConfigStore.setState({
    createMcp: async (draft) => {
      created.push(draft.name);
      return { ok: true };
    },
  });
  useMcpStore.setState({
    connect: async (name) => {
      throw new Error(`MCP server not found: ${name}`);
    },
  });
  const errors = spyOn(toast, 'error');
  try {
    await act(async () => root.render(<ThemeSystemProvider><I18nProvider><IntegrationsCatalogView /></I18nProvider></ThemeSystemProvider>));
    const body = browser.document.body;
    const card = findClickable([...body.querySelectorAll('main [role="button"]')], 'Redocly');
    if (!card) throw new Error('Redocly card missing');
    await act(async () => card.click());
    const install = [...body.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Connect');
    if (!(install instanceof HTMLElement)) throw new Error('Connect button missing');
    await act(async () => install.click());

    expect(created).toEqual(['redocly']);
    const urls = fetchSpy.mock.calls.map(([input]) => String(input instanceof Request ? input.url : input));
    expect(urls.filter((url) => url.includes('/api/config/reload'))).toEqual([]);
    expect(errors).not.toHaveBeenCalled();
  } finally {
    errors.mockRestore();
  }
});

test('a same-named skill outside the catalog folder does not count as installed', async () => {
  useSkillsStore.setState({
    skills: [
      { id: 'pdf', name: 'pdf', path: '/home/user/.claude/skills/pdf/SKILL.md', scope: 'user', source: 'claude' },
      { id: 'pdf', name: 'pdf', path: '/repo/.agents/skills/pdf/SKILL.md', scope: 'project', source: 'agents' },
    ],
  });
  await act(async () => root.render(<ThemeSystemProvider><I18nProvider><IntegrationsCatalogView /></I18nProvider></ThemeSystemProvider>));
  const railText = () => browser.document.body.querySelector('aside')?.textContent ?? '';
  expect(railText().includes('Installed0')).toBe(true);

  // The catalog's own copy, in the user's OpenCode skills folder, counts.
  await act(async () => useSkillsStore.setState({
    skills: [
      ...useSkillsStore.getState().skills,
      { id: 'pdf', name: 'pdf', path: '/home/user/.config/opencode/skills/pdf/SKILL.md', scope: 'user', source: 'opencode' },
    ],
  }));
  expect(railText().includes('Installed1')).toBe(true);
});

test('a detail page opens at its top and going back restores the browse scroll', async () => {
  await act(async () => root.render(<ThemeSystemProvider><I18nProvider><IntegrationsCatalogView /></I18nProvider></ThemeSystemProvider>));
  const body = browser.document.body;
  const scroller = body.querySelector('main');
  if (!scroller) throw new Error('Scroller missing');
  scroller.scrollTop = 600;
  await act(async () => scroller.dispatchEvent(new browser.Event('scroll')));

  const card = findClickable([...body.querySelectorAll('main [role="button"]')], 'Notion');
  if (!card) throw new Error('Notion row missing');
  await act(async () => card.click());
  expect(scroller.scrollTop).toBe(0);

  const back = findClickable([...body.querySelectorAll('nav button')], 'Integrations');
  if (!back) throw new Error('Back button missing');
  await act(async () => back.click());
  expect(scroller.scrollTop).toBe(600);
});

test('uninstalling keeps its progress on the menu that started it after the server leaves the config', async () => {
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  useMcpConfigStore.setState({
    serversByDirectory: { __default__: [{ name: 'redocly', type: 'remote', url: 'https://redocly.com/mcp', scope: 'user' }] },
    deleteMcp: async () => {
      useMcpConfigStore.setState({ serversByDirectory: { __default__: [] } });
      await finished;
      return { ok: true };
    },
  });
  await act(async () => root.render(<ThemeSystemProvider><I18nProvider><IntegrationsCatalogView /></I18nProvider></ThemeSystemProvider>));
  const body = browser.document.body;
  const button = (name: string) => [...body.querySelectorAll('button')]
    .find((item) => item.getAttribute('aria-label') === name || item.textContent?.trim() === name);
  const click = async (element: HappyElement | undefined, name: string) => {
    if (!(element instanceof HTMLElement)) throw new Error(`${name} missing`);
    await act(async () => element.click());
  };
  await click(findClickable([...body.querySelectorAll('main [role="button"]')], 'Redocly'), 'Redocly card');
  await click(button('More actions'), 'More');
  await click(findClickable([...body.querySelectorAll('[role="menuitem"]')], 'Uninstall'), 'Uninstall');
  await click(button('Remove'), 'Remove');

  expect(button('More actions')?.getAttribute('aria-busy')).toBe('true');
  expect(button('Connect')?.getAttribute('aria-busy')).toBe('false');
  expect(button('Connect')?.hasAttribute('disabled')).toBe(true);

  await act(async () => finish());
  expect(button('More actions')).toBeUndefined();
  expect(button('Connect')?.hasAttribute('disabled')).toBe(false);
});

const openEntry = async (name: string) => {
  await act(async () => root.render(<React.StrictMode><ThemeSystemProvider><I18nProvider><IntegrationsCatalogView /></I18nProvider></ThemeSystemProvider></React.StrictMode>));
  const card = findClickable([...browser.document.body.querySelectorAll('main [role="button"]')], name);
  if (!card) throw new Error(`${name} card missing`);
  await act(async () => card.click());
};
const connectButton = () => {
  const found = [...browser.document.body.querySelectorAll('main button')].find((button) => button.textContent?.trim() === 'Connect');
  if (!(found instanceof HTMLElement)) throw new Error('Connect button missing');
  return found;
};

test('where credentials are protected, Connect stores the server there and goes straight to its sign-in', async () => {
  // Given a host with the protected service, and AWS not connected yet.
  const id = 'pmcp_00000000000000a1';
  let created: { definition: { http: { url: string } }; use: unknown } | null = null;
  const ordinary: string[] = [];
  useMcpConfigStore.setState({ createMcp: async (draft) => { ordinary.push(draft.name); return { ok: true }; } });
  const opened = spyOn(browser, 'open').mockImplementation(() => null);
  const started: string[] = [];
  const connection = () => ({
    id, name: 'aws', revision: 1, enabled: true, transport: 'http', credential: 'authorization_required',
    target: { kind: 'url', label: 'https://aws-mcp.us-east-1.api.aws/mcp' },
  });
  protectedRoute = async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname.endsWith('/status')) {
      const selections = created ? { aws: { connection: id } } : {};
      return Response.json({
        host: { supported: true },
        service: { state: 'available', status: { administration: 'separate', enforcement: { status: 'protected', findings: [] }, connections: created ? [connection()] : [] } },
        selections: { global: selections, project: {}, effective: selections }, selectionsError: null,
      });
    }
    const view = () => ({ connection: { ...connection(), secrets: {}, oauth: { authorized: false, expiresAt: null, scope: null }, editable: created?.definition } });
    if (pathname.endsWith('/connections')) { created = await request.json(); return Response.json(view()); }
    if (pathname.endsWith('/oauth')) {
      started.push(pathname);
      return Response.json({ attempt: 'attempt', authorizationUrl: 'https://signin.test/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A19877%2Fcallback' });
    }
    return Response.json(view());
  };
  try {
    await openEntry('AWS');
    // When
    await act(async () => connectButton().click());
    await settleUntil(() => Boolean(browser.document.body.textContent?.includes('Waiting for')));
    // Then the service keeps it for every project, and the AWS page opens without another press.
    expect(created).toMatchObject({
      definition: { name: 'aws', transport: 'http', http: { url: 'https://aws-mcp.us-east-1.api.aws/mcp?oauth=initialize', oauth: {} } },
      use: { name: 'aws', everywhere: true, directories: [] },
    });
    expect(ordinary).toEqual([]);
    expect(started).toEqual([`/api/protected-mcp/connections/${id}/oauth`]);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(browser.document.body.textContent?.includes('Waiting for')).toBe(true);
  } finally {
    opened.mockRestore();
  }
});

const EVERYWHERE_AWS = 'pmcp_00000000000000a1';
const PROJECT_AWS = 'pmcp_00000000000000b2';
/** AWS signed in under two connections: this project uses its own, every other project the first. */
const twoAwsConnections = (answer: (request: Request) => Response | undefined) => (request: Request) => {
  const connection = (id: string, name: string) => ({
    id, name, revision: 3, enabled: true, transport: 'http', credential: 'authorized',
    target: { kind: 'url', label: 'https://aws-mcp.eu-west-1.api.aws/mcp' },
  });
  const form = emptyProtectedForm('aws-project', 'http');
  const everywhere = { aws: { connection: EVERYWHERE_AWS } };
  const here = { aws: { connection: PROJECT_AWS } };
  const answered = answer(request);
  if (answered) return answered;
  if (new URL(request.url).pathname.endsWith('/projects')) {
    return Response.json({ global: everywhere, projects: [{ directory: '/project', servers: here }, { directory: '/other', servers: null }] });
  }
  if (!new URL(request.url).pathname.endsWith('/status')) {
    return Response.json({ connection: {
      ...connection(PROJECT_AWS, 'aws-project'), secrets: {}, oauth: { authorized: true, expiresAt: null, scope: null },
      editable: definitionFromForm({ ...form, url: 'https://aws-mcp.eu-west-1.api.aws/mcp', oauth: { ...form.oauth, enabled: true } }).definition,
    } });
  }
  return Response.json({
    host: { supported: true },
    service: { state: 'available', status: {
      administration: 'separate', enforcement: { status: 'protected', findings: [] },
      connections: [connection(PROJECT_AWS, 'aws-project'), connection(EVERYWHERE_AWS, 'aws')],
    } },
    selections: { global: everywhere, project: here, effective: here }, selectionsError: null,
  });
};
const press = async (name: string) => {
  const found = findClickable([...browser.document.body.querySelectorAll('button, [role="menuitem"]')], name)
    ?? browser.document.body.querySelector<HTMLElement>(`button[aria-label="${name}"]`);
  if (!found) throw new Error(`${name} missing`);
  await act(async () => found.click());
};

const pickProject = async (name: string) => {
  await press('Where to use');
  const row = [...browser.document.body.querySelectorAll('[role="dialog"] button')].find((button) => button.textContent === name);
  if (!(row instanceof HTMLElement)) throw new Error(`${name} missing`);
  await act(async () => row.click());
};

test('the row button asks where a server goes, and connecting keeps it to that project', async () => {
  // Given two projects, the first open, and one whose repository has the server already.
  const created: Array<{ name: string; scope: string; directory: string | null | undefined }> = [];
  const said = spyOn(toast, 'success').mockImplementation(() => '');
  useMcpConfigStore.setState({ createMcp: async ({ name, scope }, directory) => { created.push({ name, scope, directory }); return { ok: true }; } });
  fetchSpy.mockImplementation(async (input) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    if (pathname.startsWith('/api/protected-mcp/')) return new Response(null, { status: 501 });
    return Response.json(pathname === '/api/config/mcp-capabilities' ? { projectLocal: true } : {});
  });
  useMcpConfigStore.setState({ serversByDirectory: { '/team': [{ name: 'redocly', type: 'remote', url: 'https://redocly.test/mcp', scope: 'project' }] } });
  useProjectsStore.setState({ projects: [{ id: 'project', path: '/project', label: 'Here' }, { id: 'other', path: '/other', label: 'Other' }, { id: 'team', path: '/team', label: 'Team' }] });
  useDirectoryStore.setState({ currentDirectory: '/project' });
  useUIStore.setState({ isMobile: true });
  try {
    await act(async () => root.render(<ThemeSystemProvider><I18nProvider><IntegrationsCatalogView /></I18nProvider></ThemeSystemProvider>));
    // When
    await press('Connect Redocly');
    // Then
    const target = () => browser.document.body.querySelector('main button[aria-label="Where to use"]')?.textContent;
    expect(created).toEqual([]);
    expect(target()).toBe('Here');
    await expect(pickProject('Team')).rejects.toThrow('Team missing');
    await pickProject('Here');
    // When
    await pickProject('Other');
    await act(async () => connectButton().click());
    await pickProject('Global');
    await act(async () => connectButton().click());
    // Then
    expect(created).toEqual([{ name: 'redocly', scope: 'local', directory: '/other' }, { name: 'redocly', scope: 'user', directory: '' }]);
    expect(said.mock.calls.map(([message]) => message)).toEqual(['Redocly installed in Other', 'Redocly installed for all your projects']);
  } finally {
    said.mockRestore();
  }
});

test('without protected storage, another account gets an address of its own and the same account goes to more projects', async () => {
  // Given a project signed in to Atlassian, and two without it.
  const created: Array<{ name: string; url: string; directory: string | null | undefined }> = [];
  const said = spyOn(toast, 'success').mockImplementation(() => '');
  const url = 'https://mcp.atlassian.com/v2/mcp';
  const configuredIn = (directory: string, address: string) => ({ [directory]: [{ name: 'atlassian', type: 'remote' as const, url: address, scope: 'local' as const }] });
  fetchSpy.mockImplementation(async (input) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    if (pathname.startsWith('/api/protected-mcp/')) return new Response(null, { status: 501 });
    return Response.json(pathname === '/api/config/mcp-capabilities' ? { projectLocal: true } : {});
  });
  useMcpConfigStore.setState({
    loadMcpConfigs: async () => true, serversByDirectory: configuredIn('/project', url),
    createMcp: async (draft, directory) => {
      created.push({ name: draft.name, url: draft.url, directory });
      useMcpConfigStore.setState(({ serversByDirectory }) => ({ serversByDirectory: { ...serversByDirectory, ...configuredIn(directory ?? '', draft.url) } }));
      return { ok: true };
    },
  });
  useProjectsStore.setState({ projects: ['project', 'other', 'third'].map((id) => ({ id, path: `/${id}`, label: id })) });
  useDirectoryStore.setState({ currentDirectory: '/project' });
  useUIStore.setState({ isMobile: true });
  try {
    await openEntry('Atlassian');
    // When
    await press('Connect another account');
    expect(connectButton().hasAttribute('disabled')).toBe(true);
    await pickProject('other');
    await act(async () => connectButton().click());
    await press('Use in another project');
    await pickProject('third');
    await act(async () => connectButton().click());
    // Then
    expect(created).toEqual([{ name: 'atlassian', url: `${url}#account-2`, directory: '/other' }, { name: 'atlassian', url, directory: '/third' }]);
    expect(said.mock.calls.map(([message]) => message)).toEqual(['Atlassian installed in third']);
    const text = browser.document.body.querySelector('main')?.textContent ?? '';
    expect(text).toContain('project and third');
  } finally {
    said.mockRestore();
  }
});

test('an account for every project, beside the one this project has, goes on to its own sign-in', async () => {
  // Given a project signed in to Atlassian, and no protected storage.
  const url = 'https://mcp.atlassian.com/v2/mcp';
  const server = (address: string, scope: 'local' | 'user') => ({ name: 'atlassian', type: 'remote' as const, url: address, scope });
  fetchSpy.mockImplementation(async (input) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    if (pathname.startsWith('/api/protected-mcp/')) return new Response(null, { status: 501 });
    return Response.json(pathname === '/api/config/mcp-capabilities' ? { projectLocal: true } : {});
  });
  useMcpConfigStore.setState({
    serversByDirectory: { '/project': [server(url, 'local')] },
    createMcp: async (draft) => {
      useMcpConfigStore.setState(({ serversByDirectory }) => ({ serversByDirectory: { ...serversByDirectory, __default__: [server(draft.url, 'user')] } }));
      return { ok: true };
    },
  });
  // The open project runs its own server, so only the default location says how the new one is.
  useMcpStore.setState({
    byDirectory: { '/project': { atlassian: { name: 'atlassian', status: { status: 'connected' } } } },
    refresh: async (options) => {
      if (options?.directory !== null) return;
      useMcpStore.setState(({ byDirectory }) => ({ byDirectory: { ...byDirectory, __global__: { atlassian: { name: 'atlassian', status: { status: 'needs_auth', error: '' } } } } }));
    },
  });
  useProjectsStore.setState({ projects: [{ id: 'project', path: '/project', label: 'Here' }] });
  useDirectoryStore.setState({ currentDirectory: '/project' });
  useUIStore.setState({ isMobile: true });
  await openEntry('Atlassian');
  // When
  await press('Connect another account');
  await pickProject('Global');
  await act(async () => connectButton().click());
  // Then
  const text = browser.document.body.querySelector('main')?.textContent ?? '';
  expect(text).toContain('Needs sign-in');
  expect(text).toContain('All other projects');
});

test('an account kept in the project config goes to another project as it is, also with protected storage', async () => {
  // Given AWS signed in from this project's config, in a region of its own.
  const server = {
    name: 'aws', type: 'remote' as const, url: 'https://aws-mcp.eu-west-1.api.aws/mcp?oauth=initialize#account-2', scope: 'local' as const,
    headers: { 'x-team': 'core' }, timeout: { execution: 90000 }, disabled: true,
  };
  const created: unknown[] = [];
  const failed = spyOn(toast, 'error').mockImplementation(() => '');
  const said = spyOn(toast, 'success').mockImplementation(() => '');
  const noConnections = { global: {}, projects: [{ directory: '/project', servers: null }, { directory: '/other', servers: null }] };
  fetchSpy.mockImplementation(async (input) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    if (pathname.endsWith('/projects') && pathname.startsWith('/api/protected-mcp/')) return Response.json(noConnections);
    if (pathname.startsWith('/api/protected-mcp/')) return Response.json({
      host: { supported: true },
      service: { state: 'available', status: { administration: 'separate', enforcement: { status: 'protected', findings: [] }, connections: [] } },
      selections: { global: {}, project: {}, effective: {} }, selectionsError: null,
    });
    return Response.json(pathname === '/api/config/mcp-capabilities' ? { projectLocal: true } : {});
  });
  useMcpConfigStore.setState({
    serversByDirectory: { '/project': [server] },
    createMcp: async (draft, directory) => {
      created.push([draft, directory]);
      if (created.length === 1) throw new Error('MCP server "aws" already exists');
      return { ok: true };
    },
  });
  useProjectsStore.setState({ projects: ['project', 'other'].map((id) => ({ id, path: `/${id}`, label: id })) });
  useDirectoryStore.setState({ currentDirectory: '/project' });
  useUIStore.setState({ isMobile: true });
  try {
    await openEntry('AWS');
    // When
    await press('Use in another project');
    // Then only the project is asked for: the region belongs to the account.
    expect(browser.document.body.querySelector('main')?.textContent).not.toContain('Region');
    // When
    await pickProject('other');
    await act(async () => connectButton().click());
    await act(async () => connectButton().click());
    // Then
    const copy = [{
      name: 'aws', url: server.url, scope: 'local', headers: [{ key: 'x-team', value: 'core' }], timeoutExecution: '90000', disabled: false,
    }, '/other'];
    expect(created).toMatchObject([copy, copy]);
    expect(failed.mock.calls).toEqual([['Could not install AWS', { description: 'MCP server "aws" already exists' }]]);
    expect(said.mock.calls.map(([message]) => message)).toEqual(['AWS installed in other']);
  } finally {
    failed.mockRestore();
    said.mockRestore();
  }
});

test('uninstalling says it removes every account the page lists, and does', async () => {
  // Given two protected accounts, and one in the config of every project.
  const removed: string[] = [];
  useMcpConfigStore.setState({
    serversByDirectory: { __default__: [{ name: 'aws', type: 'remote', url: 'https://aws-mcp.us-east-1.api.aws/mcp', scope: 'user' }] },
    deleteMcp: async (name, _directory, scope) => { removed.push(`${scope}:${name}`); return { ok: true }; },
  });
  const warned = spyOn(toast, 'warning').mockImplementation(() => '');
  protectedRoute = twoAwsConnections((request) => {
    if (request.method !== 'DELETE') return undefined;
    removed.push(new URL(request.url).pathname);
    return Response.json({ removed: true, selectionsRemoved: 0, selectionsNotUpdated: ['project-unreadable.json'] });
  });
  try {
    await openEntry('AWS');
    // When
    await press('More actions');
    await press('Uninstall');
    expect(browser.document.body.textContent?.includes('all 3 connected accounts')).toBe(true);
    await press('Remove');
    // Then the person learns that a project still points at it.
    expect(removed).toEqual(['user:aws', ...[PROJECT_AWS, EVERYWHERE_AWS].map((id) => `/api/protected-mcp/connections/${id}`)]);
    expect(warned).toHaveBeenCalledTimes(1);
  } finally {
    warned.mockRestore();
  }
});

test('another account is stored beside the first and answers to the same name in the chosen projects', async () => {
  // Given two projects, the open one on its own account, and an unused connection with the next name.
  const opened = spyOn(browser, 'open').mockImplementation(() => null);
  const created: unknown[] = [];
  protectedRoute = async (request) => {
    const { pathname } = new URL(request.url);
    if (request.method === 'POST' && pathname.endsWith('/connections')) created.push(await request.json());
    const answer = twoAwsConnections(() => undefined)(request);
    if (!pathname.endsWith('/status')) return answer;
    const status = await answer.json();
    const [connection] = status.service.status.connections;
    status.service.status.connections.push({ ...connection, id: 'pmcp_00000000000000c3', name: 'aws-2' });
    return Response.json(status);
  };
  useProjectsStore.setState({ projects: [{ id: 'project', path: '/project', label: 'Here' }, { id: 'other', path: '/other', label: 'Other' }] });
  useDirectoryStore.setState({ currentDirectory: '/project' });
  useUIStore.setState({ isMobile: true });
  try {
    await openEntry('AWS');
    // When
    await press('Connect another account');
    // Then no project is taken from the account it already uses.
    expect(connectButton().hasAttribute('disabled')).toBe(true);
    // When the person picks the project without an account of its own.
    await pickProject('Other');
    await act(async () => connectButton().click());
    await settleUntil(() => created.length > 0);
    // Then
    expect(created).toMatchObject([{ definition: { name: 'aws-3' }, use: { name: 'aws', everywhere: false, directories: ['/other'] } }]);
  } finally {
    opened.mockRestore();
  }
});

test('closing Advanced keeps a new sign-in going, and what became of it', async () => {
  // Given
  const opened = spyOn(browser, 'open').mockImplementation(() => null);
  let signal: AbortSignal | undefined;
  protectedRoute = twoAwsConnections((request) => {
    const { pathname } = new URL(request.url);
    if (pathname.includes('/oauth/attempts/')) return Response.json({ status: 'done', outcome: 'oauth_denied' });
    if (!pathname.endsWith('/oauth')) return undefined;
    signal = request.signal;
    return Response.json({ attempt: 'attempt', authorizationUrl: 'https://signin.test/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A19877%2Fcallback' });
  });
  useMcpStore.setState({
    byDirectory: { [useDirectoryStore.getState().currentDirectory || '__global__']: { aws: { name: 'aws', status: { status: 'connected' } } } },
  });
  const waiting = () => Boolean(browser.document.body.textContent?.includes('Waiting for'));
  try {
    await openEntry('AWS');
    await openAdvanced();
    jest.useFakeTimers();
    await press('Sign in again');
    await settleUntil(waiting);
    expect(waiting()).toBe(true);
    // When
    await openAdvanced();
    // Then
    expect(signal?.aborted).toBe(false);
    expect(waiting()).toBe(true);
    // When the person turns it down in the browser meanwhile.
    await act(async () => { jest.advanceTimersByTime(1500); });
    await settleUntil(() => !waiting());
    await openAdvanced();
    // Then
    expect(browser.document.body.textContent?.includes('The sign-in was cancelled.')).toBe(true);
  } finally {
    jest.useRealTimers();
    opened.mockRestore();
  }
});

test('while the protected service does not answer, Connect waits instead of leaving the credential with the agent', async () => {
  // Given
  protectedRoute = () => new Response(null, { status: 503 });
  // When
  await openEntry('Redocly');
  // Then
  expect(connectButton().hasAttribute('disabled')).toBe(true);
  expect(browser.document.body.querySelector('main [role="status"]')?.textContent).toBe("Couldn't read the protected connections.");
  // When it answers again, that there is none here.
  protectedRoute = null;
  const retry = [...browser.document.body.querySelectorAll('main button')].find((button) => button.textContent === 'Try again');
  if (!(retry instanceof HTMLElement)) throw new Error('Try again missing');
  await act(async () => retry.click());
  // Then
  expect(connectButton().hasAttribute('disabled')).toBe(false);
});
