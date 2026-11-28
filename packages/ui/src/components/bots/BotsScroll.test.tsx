import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { botItem, configuredBot } from '@/lib/bots/bots.fixture';
import { installSuggestedTasksDom, serveSuggestedTasks } from '@/lib/test-utils/suggestedTasks.fixture';

const dom = installSuggestedTasksDom();
const project = { id: 'project-1', path: '/repo' };
let revision = 1;
const definitions = [{ ...configuredBot(), projects: { [project.id]: 'merge' } }];
const server = await serveSuggestedTasks((request) => {
  const path = new URL(request.url).pathname;
  if (path.endsWith('/items/item-1')) return Response.json({ item: botItem({ revision }), reports: {}, snapshot: null });
  if (path.endsWith('/identities')) return Response.json({ identities: [] });
  if (path === '/api/bots') return Response.json({ revision: 1, definitions, presets: [] });
  if (path.endsWith('/bots')) return Response.json({ config: { concurrency: 2, retentionDays: 90, definitions }, revision, items: [botItem()], presets: [] });
  return Response.json({});
}, { projects: [project], activeProjectId: project.id });
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
const { useUIStore } = await import('@/stores/useUIStore');
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { BotsView } = await import('./BotsPage');
const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
const { createWebAPIs } = await import('../../../../web/src/api/index');
const apis = createWebAPIs();
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  revision = 1;
  useUIStore.getState().closeMainSurfaces();
  useProjectsStore.setState({ projects: [project], activeProjectId: project.id });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  useUIStore.getState().closeMainSurfaces();
});
afterAll(async () => { await server.stop(true); await dom.restore(); });

function control(label: string): HTMLButtonElement {
  const element = [...container.querySelectorAll('button')].find((entry) => entry.textContent === label || entry.getAttribute('aria-label') === label);
  if (!(element instanceof HTMLButtonElement)) throw new Error(`Missing button: ${label}`);
  return element;
}

function body(): HTMLElement {
  const element = container.firstElementChild;
  if (!(element instanceof HTMLElement) || !element.classList.contains('overflow-y-auto')) throw new Error('Missing mobile Bots scroll owner');
  return element;
}

async function waitFor(read: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (read()) return;
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  }
  throw new Error('Expected Bots view did not appear');
}

async function openList({ work = false } = {}): Promise<void> {
  await act(async () => root.render(<RuntimeAPIContext.Provider value={apis}><ThemeSystemProvider><I18nProvider><BotsView layout="mobile" onLeave={() => {}} /></I18nProvider></ThemeSystemProvider></RuntimeAPIContext.Provider>));
  await waitFor(() => !control('New bot').disabled);
  if (work) {
    await act(async () => control('Items').click());
    await waitFor(() => !control('New demand').disabled);
  }
}

describe('mobile Bots view scroll ownership', () => {
  for (const label of ['Edit', 'New bot', 'New demand']) {
    test(`starts ${label} at the mobile page top after a scrolled list`, async () => {
      // Given the real mobile page is scrolled in the list.
      await openList({ work: label === 'New demand' });
      const owner = body();
      owner.scrollTop = 180;

      // When navigation replaces the list with an editor or create form.
      await act(async () => control(label).click());

      // Then the same owning page starts at its top.
      expect(body()).toBe(owner);
      expect(owner.scrollTop).toBe(0);
    });
  }

  for (const label of ['Edit', 'New demand']) {
    test(`returns from ${label} to the list top`, async () => {
      // Given the editor or create form has been scrolled.
      await openList({ work: label === 'New demand' });
      await act(async () => control(label).click());
      const owner = body();
      owner.scrollTop = 240;

      // When Back returns to the list.
      await act(async () => control('Back').click());

      // Then list navigation clears the preceding screen's position.
      expect(owner.scrollTop).toBe(0);
    });
  }

  test('preserves list scroll when a refresh replaces its snapshot', async () => {
    // Given a scrolled list with a loaded snapshot.
    await openList();
    const owner = body();
    owner.scrollTop = 180;
    revision += 1;

    // When a fresh snapshot arrives for the same screen.
    await act(async () => control('Refresh').click());
    await waitFor(() => !control('Refresh').disabled);

    // Then resource replacement does not navigate or reset scroll.
    expect(owner.scrollTop).toBe(180);
  });

  test('preserves editor scroll while typing', async () => {
    // Given an editor scrolled below its header.
    await openList();
    await act(async () => control('Edit').click());
    const owner = body();
    owner.scrollTop = 240;
    const input = container.querySelector('input[aria-label="Name"]');
    if (!(input instanceof HTMLInputElement)) throw new Error('Missing editor name');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!setter) throw new Error('Missing native input setter');

    // When typing updates the existing definition draft.
    await act(async () => { setter.call(input, 'Renamed draft'); input.dispatchEvent(new Event('input', { bubbles: true })); });

    // Then the same editor and its user-selected position remain.
    expect(input.value).toBe('Renamed draft');
    expect(owner.scrollTop).toBe(240);
  });

  test('opens an item as one full view with a visible way back to the list top', async () => {
    // Given a scrolled list.
    await openList({ work: true });
    body().scrollTop = 180;

    // When an item opens.
    await act(async () => control('Repair parser').click());

    // Then its conversation view replaces the page scroller and offers Back.
    expect(container.firstElementChild?.classList.contains('overflow-y-auto')).toBe(false);
    await act(async () => control('Back').click());
    expect(body().scrollTop).toBe(0);
    expect(control('Repair parser')).toBeDefined();
  });

  test('covers the conversation with the work context and returns to it', async () => {
    // Given an open item on a phone-width view.
    await openList({ work: true });
    await act(async () => control('Repair parser').click());

    // When the work context opens.
    await act(async () => control('Work context').click());

    // Then the conversation is inert underneath and one control returns to it.
    const conversation = container.querySelector('section[aria-label="Repair parser"]');
    expect(conversation?.hasAttribute('inert')).toBe(true);
    await act(async () => control('Conversation').click());
    expect(conversation?.hasAttribute('inert')).toBe(false);
    expect(container.querySelector('[data-bot-context-body]')).toBeNull();
  });

  test('preserves work context scroll while refreshing the same item', async () => {
    // Given a scrolled work context whose next read has a newer item revision.
    await openList({ work: true });
    await act(async () => control('Repair parser').click());
    await act(async () => control('Work context').click());
    const owner = container.querySelector('[data-bot-context-body]');
    if (!(owner instanceof HTMLElement)) throw new Error('Missing work context body');
    owner.scrollTop = 240;
    revision += 1;

    // When the same item refreshes.
    await act(async () => control('Refresh').click());
    await waitFor(() => !control('Refresh').disabled);

    // Then an updated item record does not count as another destination.
    expect(container.querySelector('[data-bot-context-body]')).toBe(owner);
    expect(owner.scrollTop).toBe(240);
  });
});
