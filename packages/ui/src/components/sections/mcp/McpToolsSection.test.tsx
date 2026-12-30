import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { dict } from '@/lib/i18n/messages/en';
import type { McpServerState } from './mcpServerState';
import type { McpTool } from './mcpTools';
import type { McpUse } from './protectedMcpUse';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage,
  Node: browser.Node, Element: browser.Element, HTMLElement: browser.HTMLElement, HTMLInputElement: browser.HTMLInputElement,
  ShadowRoot: browser.ShadowRoot, DocumentFragment: browser.DocumentFragment, Event: browser.Event, MouseEvent: browser.MouseEvent,
  PointerEvent: browser.PointerEvent, MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser), requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
});
const fetchSpy = spyOn(globalThis, 'fetch');
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { toast } = await import('@/components/ui');
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { useUIStore } = await import('@/stores/useUIStore');
const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
const { useMcpTools } = await import('@/hooks/useMcpTools');
const { McpToolsSection } = await import('./McpToolsSection');
const container = document.createElement('div');
document.body.appendChild(container);
let root: ReturnType<typeof createRoot>;
let tools: McpTool[];
let written: Array<{ url: string; body: unknown }>;
/** What the server answers to a write; the chosen permissions unless a rule of the project holds them back. */
let answerWrite: (effects: Record<string, McpTool['effect']>) => Response;
const catalog = () => ({ status: 'ready', server: 'connected', tools });

beforeEach(() => {
  root = createRoot(container);
  written = [];
  tools = [
    { name: 'getIssue', description: 'Read one issue', readOnly: true, effect: 'allow' },
    { name: 'createIssue', description: 'Open an issue', readOnly: false, effect: 'allow' },
    { name: 'editIssue', description: 'Change an issue', readOnly: false, effect: 'deny' },
  ];
  answerWrite = (effects) => {
    tools = tools.map((tool) => ({ ...tool, effect: effects[tool.name] ?? tool.effect }));
    return Response.json(catalog());
  };
  fetchSpy.mockImplementation(async (input, init) => {
    const request = new Request(input instanceof Request ? input : new URL(String(input), browser.location.href), init);
    const { pathname, search } = new URL(request.url);
    if (!pathname.endsWith('/tools')) return Response.json({});
    if (request.method !== 'PUT') return Response.json(catalog());
    const body = await request.json();
    written.push({ url: pathname + search, body });
    return answerWrite(body.effects);
  });
});
afterEach(async () => { await act(async () => root.unmount()); });
afterAll(() => { fetchSpy.mockRestore(); browser.close(); });

const HERE: McpUse = { everywhere: false, directories: ['/project'] };
function Harness({ server, state, use }: { readonly server: string; readonly state: McpServerState; readonly use: McpUse }) {
  return <McpToolsSection server={server} catalog={useMcpTools({ server, directory: '/project', state, use })} />;
}
const mount = (state: McpServerState, server = 'jira', use = HERE) => act(async () => {
  root.render(<ThemeSystemProvider><I18nProvider><Harness server={server} state={state} use={use} /></I18nProvider></ThemeSystemProvider>);
});
const control = (label: string) => {
  const found = container.querySelector(`[role="group"][aria-label="${label}"]`);
  if (!found) throw new Error(`Missing ${label}`);
  return found;
};
const toolControl = (tool: string) => control(`Permission for jira / ${tool}`);
const chosen = (group: Element) => group.querySelector('[aria-pressed="true"]')?.textContent ?? null;
const choose = async (group: Element, label: string) => {
  const option = [...group.querySelectorAll('button')].find((button) => button.textContent === label);
  if (!option) throw new Error(`Missing ${label}`);
  await act(async () => { option.click(); });
};

test('one tool and a whole group change permission without naming a tool by hand', async () => {
  // Given a connected server whose changing tools have different permissions.
  await mount('connected');
  const group = () => control('Permission for Can change data');
  expect(chosen(group())).toBeNull();
  // When one tool, then the group changes.
  await choose(toolControl('getIssue'), dict['mcpToolPermissions.ask']);
  await choose(group(), dict['mcpToolPermissions.ask']);
  // Then each write names the tools it covers and the list shows the result.
  expect(written).toEqual([
    { url: '/api/config/mcp/jira/tools?directory=%2Fproject', body: { effects: { getIssue: 'ask' } } },
    { url: '/api/config/mcp/jira/tools?directory=%2Fproject', body: { effects: { createIssue: 'ask', editIssue: 'ask' } } },
  ]);
  expect(chosen(group())).toBe(dict['mcpToolPermissions.ask']);
  expect(['getIssue', 'createIssue', 'editIssue'].map((tool) => chosen(toolControl(tool)))).toEqual(Array(3).fill(dict['mcpToolPermissions.ask']));
});

test('a permission is chosen for the open project, for another one, or for all of them', async () => {
  // Given a server every project uses.
  useUIStore.setState({ isMobile: true });
  useProjectsStore.setState({ projects: [{ id: 'one', path: '/project', label: 'One' }, { id: 'two', path: '/other', label: 'Two' }], activeProjectId: 'one' });
  const target = () => {
    const found = container.querySelector<HTMLButtonElement>(`[aria-label="${dict['settings.mcp.tools.target']}"]`);
    if (!found) throw new Error('Missing target');
    return found;
  };
  const pick = async (label: string) => {
    await act(async () => { target().click(); });
    const row = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((entry) => entry.textContent === label);
    if (!row) throw new Error(`Missing ${label}`);
    await act(async () => { row.click(); });
  };
  try {
    await mount('connected', 'jira', { everywhere: true, directories: ['/project', '/other'] });
    expect(target().textContent).toBe('One');
    // When
    await choose(toolControl('getIssue'), dict['mcpToolPermissions.ask']);
    await pick('Two');
    await choose(toolControl('getIssue'), dict['settings.mcp.tools.block']);
    await pick('Global');
    await choose(toolControl('getIssue'), dict['mcpToolPermissions.allow']);
    // Then
    expect(written).toEqual([
      { url: '/api/config/mcp/jira/tools?directory=%2Fproject', body: { effects: { getIssue: 'ask' } } },
      { url: '/api/config/mcp/jira/tools?directory=%2Fother', body: { effects: { getIssue: 'deny' } } },
      { url: '/api/config/mcp/jira/tools?directory=%2Fproject&scope=global', body: { effects: { getIssue: 'allow' } } },
    ]);
  } finally {
    useUIStore.setState({ isMobile: false });
    useProjectsStore.setState({ projects: [], activeProjectId: null });
  }
});

test('a permission this project overrides goes back and says why', async () => {
  // Given
  const warned = spyOn(toast, 'warning').mockImplementation(() => '');
  answerWrite = () => Response.json(catalog());
  await mount('connected');
  try {
    // When
    await choose(toolControl('getIssue'), dict['settings.mcp.tools.block']);
    // Then
    expect(chosen(toolControl('getIssue'))).toBe(dict['mcpToolPermissions.allow']);
    expect(warned.mock.calls.map(([message]) => message)).toEqual([dict['settings.mcp.tools.projectRule'].replace('{tool}', 'getIssue')]);
  } finally { warned.mockRestore(); }
});

test('a write the server refuses puts the saved permission back', async () => {
  // Given
  const failed = spyOn(toast, 'error').mockImplementation(() => '');
  answerWrite = () => new Response(null, { status: 500 });
  await mount('connected');
  try {
    // When
    await choose(toolControl('getIssue'), dict['settings.mcp.tools.block']);
    // Then
    expect(chosen(toolControl('getIssue'))).toBe(dict['mcpToolPermissions.allow']);
    expect(failed.mock.calls.map(([message]) => message)).toEqual([dict['settings.mcp.tools.saveFailed']]);
  } finally { failed.mockRestore(); }
});

test('opening another server never shows the first one\'s tools under its name', async () => {
  // Given
  await mount('connected');
  expect(container.querySelectorAll('li')).toHaveLength(3);
  // When the next server has not answered yet.
  let answer: (response: Response) => void = () => undefined;
  fetchSpy.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  await mount('connected', 'sentry');
  // Then
  expect(container.querySelectorAll('li')).toHaveLength(0);
  expect(container.querySelector('[role="status"]')?.textContent).toBe(dict['settings.mcp.tools.loading']);
  await act(async () => { answer(Response.json({ status: 'ready', server: 'connected', tools: [{ name: 'findIssue', description: '', readOnly: true, effect: 'allow' }] })); });
  expect([...container.querySelectorAll('li')].map((row) => row.textContent?.includes('findIssue'))).toEqual([true]);
});

for (const [state, reason] of [
  ['needs_sign_in', 'settings.mcp.tools.signIn'], ['failed', 'settings.mcp.tools.failed'], ['off', 'settings.mcp.tools.off'],
  ['connected', 'settings.mcp.tools.loading'],
] as const) {
  test(`a server that lists no tools while ${state} says what is missing`, async () => {
    tools = [];
    await mount(state);
    expect(container.querySelector('[role="status"]')?.textContent).toBe(dict[reason]);
  });
}
