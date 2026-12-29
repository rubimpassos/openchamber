import { afterAll, afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { z } from 'zod';
import type { ProtectedDefinition, getProtectedAwsSsoAttempt } from './protectedMcp';
import { connectionViewSchema } from './protectedMcpSchemas';
import { dict } from '@/lib/i18n/messages/en';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage,
  Node: browser.Node, Element: browser.Element, HTMLElement: browser.HTMLElement, HTMLInputElement: browser.HTMLInputElement,
  HTMLTextAreaElement: browser.HTMLTextAreaElement, HTMLButtonElement: browser.HTMLButtonElement, ShadowRoot: browser.ShadowRoot,
  DocumentFragment: browser.DocumentFragment, KeyboardEvent: browser.KeyboardEvent, Event: browser.Event,
  MouseEvent: browser.MouseEvent, PointerEvent: browser.PointerEvent, FocusEvent: browser.FocusEvent,
  CustomEvent: browser.CustomEvent, MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser), requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
});
const settings = { home: '/test', projects: [{ id: 'project', path: '/project' }], activeProjectId: 'project' };
const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(settings));
const openSpy = spyOn(browser, 'open').mockImplementation(() => null);
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { useMcpStore } = await import('@/stores/useMcpStore');
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { opencodeClient } = await import('@/lib/opencode/client');
const { ProtectedMcpPage } = await import('./ProtectedMcpPage');
const { openAdvanced } = await import('./mcpPage.fixture');
const { useProtectedMcp } = await import('./protectedMcp');
const initialRuntime = useMcpStore.getState();
const disconnectSpy = spyOn(opencodeClient, 'disconnectMcpServer');
const connectSpy = spyOn(opencodeClient, 'connectMcpServer');
const clipboardSpy = spyOn(browser.navigator.clipboard, 'writeText');
const id = 'pmcp_00000000000000a1';
const fixture: ProtectedDefinition = {
  name: 'aws', enabled: true, transport: 'stdio', policy: {},
  stdio: { command: '/opt/mcp/aws', args: [], env: {}, awsSso: { startUrl: 'https://example.awsapps.com/start', region: 'us-east-1',
    profiles: [{ name: 'read', accountId: '001234567890', roleName: 'ReadOnly' }], defaultProfile: 'read' } },
};
const link = 'https://device.sso.us-east-1.amazonaws.com/?user_code=ABCD-EFGH';
const container = document.createElement('div');
document.body.appendChild(container);
let root: ReturnType<typeof createRoot>;
let definition: ProtectedDefinition;
let authorized: boolean;
let revision: number;
let expiresIn: number;
let reads: number;
let polls: Request[];
let pollResult: Awaited<ReturnType<typeof getProtectedAwsSsoAttempt>>;
let pollFailures: number;
function deferred<Value>() {
  let resolve: (value: Value) => void = () => {
    throw new Error('Deferred promise was not initialized');
  };
  const promise = new Promise<Value>((done) => { resolve = done; });
  return { promise, resolve };
}
let blockedPoll: ReturnType<typeof deferred<Response>> | null;
let submitted: ProtectedDefinition | null;
const reconnected: string[] = [];
const view = () => ({
  id, name: definition.name, revision, enabled: definition.enabled, transport: definition.transport,
  secrets: {}, credential: authorized ? 'authorized' : 'authorization_required',
  awsSso: { authorized, expiresAt: authorized ? 2000000000000 : null }, editable: definition,
});
beforeEach(() => {
  root = createRoot(container); definition = fixture; authorized = false; revision = 4; expiresIn = 60000; reads = 0;
  polls = []; pollResult = { status: 'pending' }; pollFailures = 0; blockedPoll = null; submitted = null; reconnected.length = 0;
  openSpy.mockReset(); openSpy.mockImplementation(() => null); clipboardSpy.mockReset(); clipboardSpy.mockResolvedValue(undefined);
  disconnectSpy.mockResolvedValue(undefined);
  connectSpy.mockImplementation(async (name) => { reconnected.push(name); });
  useMcpStore.setState({ ...initialRuntime, refresh: async () => {} });
  useProjectsStore.setState({ projects: settings.projects, activeProjectId: 'project' });
  fetchSpy.mockImplementation(async (input, init) => {
    const request = new Request(input instanceof Request ? input : new URL(String(input), browser.location.href), init);
    const path = new URL(request.url).pathname;
    if (path.endsWith('/status')) return Response.json({ host: { supported: true },
      service: { state: 'available', status: { administration: 'separate', enforcement: { status: 'protected', findings: [] }, connections: [] } },
      selections: { global: { alias: { connection: id } }, project: {}, effective: { alias: { connection: id } } }, selectionsError: null });
    if (path === `/api/protected-mcp/connections/${id}`) {
      if (request.method === 'PUT') {
        const body = z.object({ definition: z.unknown(), expectedRevision: z.number() }).parse(await request.json());
        definition = connectionViewSchema.parse({ ...view(), editable: body.definition }).rawEditable;
        submitted = definition; revision += 1;
      } else reads += 1;
      return Response.json({ connection: view() });
    }
    if (path.endsWith('/aws-sso')) {
      expect(await request.json()).toEqual({ expectedRevision: revision });
      return Response.json({ attempt: 'attempt-one', verificationUriComplete: link, userCode: 'ABCD-EFGH', expiresAt: Date.now() + expiresIn });
    }
    if (path.includes('/aws-sso/attempts/')) {
      polls.push(request);
      if (blockedPoll) return blockedPoll.promise;
      if (pollFailures-- > 0) return Response.json({ code: 'service_unavailable' }, { status: 503 });
      if (pollResult.outcome === 'authorized') authorized = true;
      return Response.json(pollResult);
    }
    return Response.json(settings);
  });
});
afterEach(async () => { await act(async () => root.unmount()); jest.useRealTimers(); });
afterAll(() => {
  fetchSpy.mockRestore(); openSpy.mockRestore(); disconnectSpy.mockRestore(); connectSpy.mockRestore(); clipboardSpy.mockRestore(); browser.close();
});
function Harness() {
  const protectedMcp = useProtectedMcp('/project');
  return <ProtectedMcpPage mode={{ kind: 'edit', id }} directory="/project" protectedMcp={protectedMcp} />;
}
const mount = async () => { await act(async () => root.render(<I18nProvider><Harness /></I18nProvider>)); };
const button = (label: string) => {
  const found = [...container.querySelectorAll('button')].find((entry) => entry.textContent === label);
  if (!found) throw new Error(`Missing button ${label}`);
  return found;
};
const field = (label: string) => {
  const found = [...container.querySelectorAll('input')].find((entry) => entry.getAttribute('aria-label') === label);
  if (!found) throw new Error(`Missing field ${label}`);
  return found;
};
const click = async (target: HTMLElement) => { await act(async () => target.click()); };
const tick = async (ms: number) => { await act(async () => jest.advanceTimersByTime(ms)); };
const edit = async (label: string, value: string) => {
  const input = field(label);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!setter) throw new Error('Missing native input setter');
  await act(async () => { setter.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); });
};
const start = async () => { await mount(); jest.useFakeTimers(); await click(button(dict['settings.mcp.protectedPage.actions.signIn'])); };

test('AWS fields save all profile mappings and preserve account IDs as strings', async () => {
  await mount();
  await openAdvanced(container);
  await edit(dict['settings.mcp.protectedPage.aws.startUrl'], 'https://other.awsapps.com/start');
  await edit(dict['settings.mcp.protectedPage.aws.region'], 'eu-west-1');
  await edit(`${dict['settings.mcp.protectedPage.aws.profileName']} 1`, 'reader');
  await edit(`${dict['settings.mcp.protectedPage.aws.accountId']} 1`, '009876543210');
  await edit(`${dict['settings.mcp.protectedPage.aws.roleName']} 1`, 'Reader');
  await edit(dict['settings.mcp.protectedPage.aws.defaultProfile'], 'reader');
  await click(button(dict['settings.mcp.protectedPage.aws.addProfile']));
  await edit(`${dict['settings.mcp.protectedPage.aws.profileName']} 2`, 'writer');
  await edit(`${dict['settings.mcp.protectedPage.aws.accountId']} 2`, '123456789012');
  await edit(`${dict['settings.mcp.protectedPage.aws.roleName']} 2`, 'Writer');
  expect(button(dict['settings.mcp.protectedPage.actions.signIn']).disabled).toBe(true);
  await click(button(dict['settings.mcp.protectedPage.actions.save']));
  expect(submitted).toMatchObject({ stdio: { awsSso: {
    startUrl: 'https://other.awsapps.com/start', region: 'eu-west-1', defaultProfile: 'reader',
    profiles: [{ name: 'reader', accountId: '009876543210', roleName: 'Reader' }, { name: 'writer', accountId: '123456789012', roleName: 'Writer' }],
  } } });
  expect(container.querySelector('[data-protected-save]')).toBeNull();
});

test('device sign-in keeps Open and Copy available and reconnects the effective alias after authorization', async () => {
  await start();
  expect(field(dict['settings.mcp.protectedPage.aws.code']).value).toBe('ABCD-EFGH');
  expect(field(dict['settings.providers.page.auth.oauth.linkLabel']).value).toBe(link);
  await click(button(dict['settings.providers.page.actions.open']));
  const copyButtons = [...container.querySelectorAll('button')].filter((entry) => entry.textContent === dict['settings.providers.page.actions.copy']);
  for (const entry of copyButtons) await click(entry);
  expect(clipboardSpy.mock.calls.map(([value]) => value)).toEqual(['ABCD-EFGH', link]);
  expect(openSpy).toHaveBeenCalledTimes(2);
  pollResult = { status: 'done', outcome: 'authorized' };
  await tick(1500);
  expect(reconnected).toEqual(['alias']);
  expect(container.textContent).toContain(new Date(2000000000000).toLocaleString('en'));
  expect(button(dict['settings.mcp.protectedPage.actions.signInAgain']).disabled).toBe(false);
  await tick(60000);
  expect(polls).toHaveLength(1);
});

for (const outcome of ['aws_sso_expired', 'aws_sso_denied', 'aws_sso_connection_changed', 'aws_sso_exchange_failed', 'unknown'] as const) {
  test(`AWS ${outcome} reloads the connection and offers another sign-in`, async () => {
    await start();
    pollResult = outcome === 'unknown' ? { status: 'unknown' } : { status: 'done', outcome };
    await tick(1500);
    expect(reads).toBe(2);
    expect(reconnected).toEqual([]);
    expect(container.textContent).toContain(dict[`settings.mcp.protectedPage.error.${outcome === 'unknown' ? 'aws_sso_expired' : outcome}`]);
    expect(button(dict['settings.mcp.protectedPage.actions.signIn']).disabled).toBe(false);
  });
}
test('failed attempt reads keep the code available until the server deadline ends polling', async () => {
  expiresIn = 4000; pollFailures = 10;
  await start();
  await tick(1500);
  expect(field(dict['settings.mcp.protectedPage.aws.code']).value).toBe('ABCD-EFGH');
  await tick(2500);
  expect(container.textContent).toContain(dict['settings.mcp.protectedPage.error.aws_sso_expired']);
  const ended = polls.length;
  await tick(10000);
  expect(polls).toHaveLength(ended);
  expect(reads).toBe(2);
});
for (const leave of ['cancel', 'unmount'] as const) {
  test(`${leave} aborts an in-flight poll and ignores its late authorization`, async () => {
    await start();
    blockedPoll = deferred<Response>();
    await tick(1500);
    await tick(5000);
    expect(polls).toHaveLength(1);
    if (leave === 'cancel') await click(button(dict['settings.common.actions.cancel']));
    else await act(async () => root.render(null));
    expect(polls[0]?.signal.aborted).toBe(true);
    await act(async () => blockedPoll?.resolve(Response.json({ status: 'done', outcome: 'authorized' })));
    await tick(60000);
    expect(reconnected).toEqual([]);
    expect(reads).toBe(1);
    expect(polls).toHaveLength(1);
  });
}
