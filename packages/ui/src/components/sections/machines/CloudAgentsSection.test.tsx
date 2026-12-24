import { afterEach, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act, type ContextType } from 'react';
import '@/stores/useDirectoryStore';

const environments = [{ id: 'env_1', name: 'Default' }, { id: 'env_2', name: 'Android builds' }];
const off = { enabled: false, signIn: { state: 'ready', account: 'someone@example.com' }, environments: null, environmentId: null, model: null };
const choices = { enabled: true, environments, environmentId: 'env_1', model: null };
const on = { ...off, ...choices };
const project = { directory: '/w/app', repository: 'example/app', environmentId: null, reachable: true, mainBranch: { name: 'main', protected: true } };

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const show = async (answer: (path: string, method: string) => { body: object; status?: number }) => {
  const browser = new Window({ url: 'http://localhost/' });
  const requests: { path: string; method: string; body: unknown }[] = [];
  const globals = {
    window: browser, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage,
    HTMLElement: browser.HTMLElement, Element: browser.Element, Node: browser.Node, Event: browser.Event, CustomEvent: browser.CustomEvent,
    MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
    getComputedStyle: browser.getComputedStyle.bind(browser),
    requestAnimationFrame: browser.requestAnimationFrame.bind(browser), cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  Object.assign(globalThis, globals);
  const request = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    const method = init?.method ?? 'GET';
    requests.push({ path, method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    const { body, status = 200 } = answer(path, method);
    return Response.json(body, { status });
  });
  const { createRoot } = await import('react-dom/client');
  const { I18nProvider } = await import('@/lib/i18n');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { ThemeSystemContext } = await import('@/contexts/theme-system-context');
  const { getDefaultTheme } = await import('@/lib/theme/themes');
  const { createWebAPIs } = await import('../../../../../web/src/api/index');
  const { CloudAgentsSection } = await import('./CloudAgentsSection');
  const { useEnterprisePolicyStore } = await import('@/stores/useEnterprisePolicyStore');
  useEnterprisePolicyStore.setState({ status: 'known' });
  // SAFETY: the section reads only `currentTheme`, for the terminal it opens.
  const theme = { currentTheme: getDefaultTheme(false) } as ContextType<typeof ThemeSystemContext>;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    request.mockRestore();
    await browser.happyDOM.close();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  await act(async () => root.render(
    <I18nProvider><RuntimeAPIContext.Provider value={createWebAPIs()}><ThemeSystemContext.Provider value={theme}><CloudAgentsSection /></ThemeSystemContext.Provider></RuntimeAPIContext.Provider></I18nProvider>,
  ));
  await act(async () => { await new Promise((resolve) => requestAnimationFrame(resolve)); });
  return { host, requests, checkbox: () => host.querySelector<HTMLElement>('[role="checkbox"]'), select: (label: string) => host.querySelector(`[aria-label="${label}"]`) };
};

test('turning it on brings the environments, the model and the projects', async () => {
  const { host, requests, checkbox, select } = await show((path, method) => {
    if (path === '/api/cloud-agents/projects') return { body: { projects: [project] } };
    return { body: method === 'PUT' ? choices : off };
  });
  expect(checkbox()?.getAttribute('aria-checked')).toBe('false');
  expect(select('Environment')).toBeNull();
  await act(async () => checkbox()?.click());
  expect(requests.filter(({ method }) => method === 'PUT')).toEqual([{ path: '/api/cloud-agents', method: 'PUT', body: { enabled: true } }]);
  expect(checkbox()?.getAttribute('aria-checked')).toBe('true');
  expect(select('Environment')?.textContent).toContain('Default');
  expect(select('Model')?.textContent).toContain("Claude's default");
  expect(select('Environment for example/app')).not.toBeNull();
  expect(host.textContent).not.toContain("GitHub doesn't protect");
});

test('without a claude.ai sign-in it cannot be turned on, and says what is missing', async () => {
  const { host, checkbox } = await show(() => ({ body: { ...off, signIn: { state: 'signed-out' } } }));
  expect(checkbox()?.hasAttribute('aria-disabled')).toBe(true);
  expect(host.textContent).toContain("Claude Code isn't signed in on this computer.");
});

test('it can be turned off while Claude Code gives no answer', async () => {
  const { host, checkbox } = await show((_path, method) => ({ body: method === 'PUT' ? { ...choices, enabled: false } : { ...on, signIn: { state: 'unreachable', reason: 'no answer in time' } } }));
  expect(host.textContent).toContain('no answer in time');
  await act(async () => checkbox()?.click());
  expect(checkbox()?.getAttribute('aria-checked')).toBe('false');
});

test('a refusal keeps the switch off and shows the reason', async () => {
  const { host, checkbox } = await show((_path, method) => (method === 'PUT' ? { status: 502, body: { error: 'no answer in time', code: 'claude_unreachable' } } : { body: off }));
  await act(async () => checkbox()?.click());
  expect(checkbox()?.getAttribute('aria-checked')).toBe('false');
  expect(host.querySelector('.text-destructive')?.textContent).toContain('no answer in time');
});

test('warns about a main branch GitHub leaves open and a repository Claude cannot open', async () => {
  const { host } = await show((path) => (path === '/api/cloud-agents/projects'
    ? { body: { projects: [
      { ...project, mainBranch: { name: 'develop', protected: false } },
      { ...project, repository: 'example/private', reachable: false },
      { ...project, repository: 'example/unknown', reachable: null, mainBranch: null },
    ] } }
    : { body: on }));
  const rows = (text: string) => [...host.querySelectorAll('p')].filter((row) => row.textContent?.includes(text)).length;
  expect(rows("GitHub doesn't protect develop")).toBe(1);
  expect(rows("Claude can't open this repository on GitHub.")).toBe(1);
  expect(rows("Couldn't check whether the main branch is protected")).toBe(1);
});
