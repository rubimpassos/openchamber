import { afterAll, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { dict } from '@/lib/i18n/messages/en';
import type { McpServerStatus } from '@/lib/opencode/model';
import type { ProtectedMcpStatus, useProtectedMcp } from './protectedMcp';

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
const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
  const url = input instanceof Request ? input.url : String(input);
  return Response.json(url.includes('/api/config') ? [] : { home: '/test' });
});
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
const { useMcpConfigStore } = await import('@/stores/useMcpConfigStore');
const { useMcpStore } = await import('@/stores/useMcpStore');
const { useUIStore } = await import('@/stores/useUIStore');
const { McpGrid } = await import('./McpGrid');

let root: ReturnType<typeof createRoot> | null = null;
const signIns: unknown[] = [];
afterAll(async () => {
  await act(async () => root?.unmount());
  fetchSpy.mockRestore();
  browser.close();
});

const configuredServer = { name: 'context7', type: 'remote' as const, url: 'https://mcp.context7.com/mcp', scope: 'user' as const };
const runtimeStatuses = {
  context7: { name: 'context7', status: { status: 'connected' as const } },
  opencode_console: { name: 'opencode_console', status: { status: 'connected' as const } },
};

const protectedStatus: ProtectedMcpStatus = {
  host: { supported: true },
  service: { state: 'available', status: {
    administration: 'separate', enforcement: { status: 'protected', findings: [] },
    connections: [{ id: 'private-github', name: 'private-github', revision: 3, enabled: true,
      transport: 'stdio', target: { kind: 'command', label: '/usr/bin/fixture' }, credential: 'stored' }],
  } },
  selections: { global: { github: { connection: 'private-github' } }, project: null, effective: { github: { connection: 'private-github' } } },
  selectionsError: null,
};

/** Renders configured, protected and runtime-reported servers together. */
const renderGrid = async (options?: {
  readonly configsLoaded?: boolean;
  readonly servers?: ReturnType<typeof useMcpConfigStore.getState>['mcpServers'];
  readonly statuses?: Record<string, McpServerStatus>;
  readonly protectedState?: ReturnType<typeof useProtectedMcp>['state'];
}): Promise<string> => {
  await act(async () => root?.unmount());
  useMcpConfigStore.setState({
    selectedMcpName: null,
    selectedProtectedId: null,
    mcpDraft: null,
    isLoading: false,
    loadMcpConfigs: async () => true,
    // An absent key means the directory's config catalog has not been read yet.
    serversByDirectory: options?.configsLoaded === false ? {} : { __default__: options?.servers ?? [configuredServer] },
  });
  useMcpStore.setState({
    refresh: async () => {},
    getStatusForDirectory: () => options?.statuses ?? runtimeStatuses,
    diagnosticsByDirectory: {},
  });
  const container = document.createElement('div');
  document.body.replaceChildren(container);
  root = createRoot(container);
  const page = root;
  await act(async () => { page.render(<I18nProvider><ThemeSystemProvider><McpGrid onSignIn={(target) => signIns.push(target)} protectedMcp={{
    state: options?.protectedState ?? { kind: 'unsupported' }, reload: async () => {}, change: async () => {},
  }} /></ThemeSystemProvider></I18nProvider>); });
  return container.textContent ?? '';
};

test('a server OpenCode added at runtime gets a read-only row beside the configured ones', async () => {
  // Given the runtime also reports the configured server.
  // When
  const body = await renderGrid();
  // Then
  expect(document.querySelectorAll('[title="context7"]')).toHaveLength(1);
  expect(body).toContain('opencode_console');
});

test('the runtime row opens nothing and offers no delete', async () => {
  // Given
  // When
  await renderGrid();
  // Then
  expect(document.querySelector('[title="opencode_console"]')?.closest('button')).toBeNull();
  const buttons = [...document.body.querySelectorAll('button')];
  // The configured row opens the detail page; the runtime
  // row has no config to open and no delete action to offer.
  expect(buttons.some((button) => button.textContent?.includes('opencode_console'))).toBe(false);
  expect(buttons.some((button) => (button.getAttribute('aria-label') ?? '').includes('opencode_console'))).toBe(false);
});

test('a runtime row waits for the config catalog instead of flashing read-only rows', async () => {
  // Given the status map is populated from elsewhere while this directory's
  // config is still loading; every server would then read as runtime-only.
  // When
  const body = await renderGrid({ configsLoaded: false });
  // Then
  expect(body).not.toContain('opencode_console');
});

test('runtime-only servers keep search visible without a configured or protected card', async () => {
  // Given a successful empty config read.
  // When
  const body = await renderGrid({ servers: [], statuses: { opencode_console: runtimeStatuses.opencode_console } });
  // Then
  expect(document.querySelector('[title="opencode_console"]')).not.toBeNull();
  expect(document.querySelector(`input[placeholder="${dict['settings.mcp.grid.searchPlaceholder']}"]`)).not.toBeNull();
  expect(body).not.toContain(dict['settings.mcp.grid.empty']);
});

test('a protected runtime alias keeps one editable card owned by its connection', async () => {
  // Given a protected selection with a different name from its connection.
  const statuses = { ...runtimeStatuses, github: { name: 'github', status: { status: 'connected' as const } } };
  // When
  await renderGrid({ statuses, protectedState: { kind: 'ready', status: protectedStatus } });
  // Then
  expect(document.querySelectorAll('[title="github"]')).toHaveLength(1);
  const card = document.querySelector<HTMLButtonElement>('button:has([title="github"])');
  expect(card?.textContent).toContain(dict['settings.mcp.page.scope.protected']);
  await act(async () => { card?.click(); });
  expect(useMcpConfigStore.getState().selectedProtectedId).toBe('private-github');
  expect(useMcpConfigStore.getState().selectedMcpName).toBeNull();
});

test('a protected runtime alias waits for protected discovery before its editable card appears', async () => {
  // Given ordinary configs have loaded while protected discovery is pending.
  const statuses = { ...runtimeStatuses, github: { name: 'github', status: { status: 'connected' as const } } };
  await renderGrid({ statuses, protectedState: { kind: 'loading' } });
  expect(document.querySelector('[title="github"]')).toBeNull();
  expect(document.querySelector('[title="opencode_console"]')).toBeNull();
  // When protected discovery completes for the same grid.
  await act(async () => { root?.render(<I18nProvider><ThemeSystemProvider><McpGrid onSignIn={() => {}} protectedMcp={{
    state: { kind: 'ready', status: protectedStatus }, reload: async () => {}, change: async () => {},
  }} /></ThemeSystemProvider></I18nProvider>); });
  // Then the alias is editable through its protected connection and runtime-only rows appear.
  expect(document.querySelectorAll('[title="github"]')).toHaveLength(1);
  expect(document.querySelector('button:has([title="github"])')).not.toBeNull();
  expect(document.querySelector('[title="opencode_console"]')?.closest('button')).toBeNull();
});

test('an orphaned protected runtime name keeps only its unavailable cleanup card', async () => {
  // Given a global selection whose connection no longer exists.
  const status: ProtectedMcpStatus = { ...protectedStatus, service: { state: 'unreachable' } };
  const statuses = { ...runtimeStatuses, github: { name: 'github', status: { status: 'failed' as const, error: 'Unavailable' } } };
  // When
  await renderGrid({ statuses, protectedState: { kind: 'ready', status } });
  // Then
  expect(document.querySelectorAll('[title="github"]')).toHaveLength(1);
  const card = document.querySelector('[title="github"]')?.closest('li');
  expect(document.querySelector('[title="github"]')?.closest('button')).toBeNull();
  expect(card?.textContent).toContain(dict['settings.mcp.protected.unavailable']);
  expect([...document.querySelectorAll('button')].some((button) => button.getAttribute('aria-label') === dict['settings.mcp.grid.actionsAria'].replace('{name}', 'github'))).toBe(true);
});

const stepOf = (name: string) => {
  const row = document.querySelector(`[title="${name}"]`)?.closest('li');
  // The row opens the server and the menu is an icon; the one button left is the next step.
  const button = [...row?.querySelectorAll('button') ?? []].find((candidate) => !candidate.contains(document.querySelector(`[title="${name}"]`)) && !candidate.getAttribute('aria-label'));
  return { step: button?.textContent ?? undefined, text: row?.textContent ?? '', click: async () => { await act(async () => { button?.click(); }); } };
};
const aws = { name: 'aws', type: 'remote' as const, url: 'https://aws-mcp.eu-west-1.api.aws/mcp?oauth=initialize', scope: 'user' as const };
const database = { name: 'postgres', type: 'local' as const, command: ['pg'], scope: 'user' as const, disabled: true };

test('a server that needs sign-in offers it, and one added from the catalog says which account it is', async () => {
  // Given one server waiting for its person and one that works.
  signIns.length = 0;
  await renderGrid({
    servers: [aws, configuredServer],
    statuses: { ...runtimeStatuses, context7: { name: 'context7', status: { status: 'needs_auth' as const, error: 'Unauthorized' } }, aws: { name: 'aws', status: { status: 'connected' as const } } },
  });
  // Then the working one offers nothing and names its account.
  expect(stepOf('aws').step).toBeUndefined();
  expect(stepOf('aws').text).toContain('AWS account, eu-west-1');
  expect(stepOf('context7').step).toBe(dict['settings.mcp.page.actions.signIn']);
  // When its button is pressed.
  await stepOf('context7').click();
  // Then the page opens on that server's sign-in.
  expect(signIns).toEqual([{ server: 'context7' }]);
});

test('turning a server on from the list saves it, instead of connecting it until the next start', async () => {
  // Given a server its config keeps off.
  const updates: unknown[] = [];
  await renderGrid({ servers: [database], statuses: {} });
  useMcpConfigStore.setState({ updateMcp: async (name, changes) => { updates.push([name, changes]); return { ok: true }; } });
  await act(async () => {});
  expect(stepOf('postgres').text).toContain(dict['settings.mcp.list.off']);
  // When
  await stepOf('postgres').click();
  // Then
  expect(updates).toEqual([['postgres', { disabled: false }]]);
});

test('a failed server shows its error and one way to try again', async () => {
  // Given
  const attempts: string[] = [];
  await renderGrid({ statuses: { ...runtimeStatuses, context7: { name: 'context7', status: { status: 'failed' as const, error: 'connect ECONNREFUSED' } } } });
  useMcpStore.setState({ connect: async (name) => { attempts.push(name); } });
  await act(async () => {});
  // Then
  expect(stepOf('context7').text).toContain('connect ECONNREFUSED');
  // When
  await stepOf('context7').click();
  // Then
  expect(attempts).toEqual(['context7']);
});

test('adding opens the catalog, and a server it does not have starts from a blank form', async () => {
  // Given
  await renderGrid();
  useUIStore.setState({ isSettingsDialogOpen: true, isIntegrationsCatalogOpen: false });
  const press = async (label: string) => {
    const button = [...document.querySelectorAll('button')].find((candidate) => candidate.textContent === label);
    await act(async () => { button?.click(); });
  };
  // When
  await press(dict['settings.mcp.list.otherServer']);
  // Then
  expect(useMcpConfigStore.getState().mcpDraft?.name).toBe('new-mcp-server');
  expect(useUIStore.getState().isIntegrationsCatalogOpen).toBe(false);
  // When
  await press(dict['settings.mcp.list.add']);
  // Then
  expect(useUIStore.getState().isIntegrationsCatalogOpen).toBe(true);
  expect(useUIStore.getState().isSettingsDialogOpen).toBe(false);
});
