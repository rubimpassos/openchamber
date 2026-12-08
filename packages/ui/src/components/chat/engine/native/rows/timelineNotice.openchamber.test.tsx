import { afterAll, afterEach, expect, test } from 'bun:test';
import type { MobileAppActions } from '@/apps/mobileAppContext';
import type { Metadata, SyntheticMessage } from '@/lib/opencode/model';
import type { TimelineRowContextValue } from '../../../timeline/timelineRowContext';
import type { RenderRow } from '../../../timeline/types';
import type { NativeContext } from '../types';
import { installDom } from '../testing/dom';

const dom = installDom();
const { ParityHarness } = await import('../testing/parity');
const { RowView } = await import('./rowView');
const { createLiveTailStore } = await import('../../../timeline/liveTailStore');
const { useUIStore } = await import('@/stores/useUIStore');
const { loadMarkdownRendererModule } = await import('../../../markdownRendererLoader');
await loadMarkdownRendererModule();

const sessionID = 'notice-session';
const noop = () => {};
const env: TimelineRowContextValue = {
    turnExpansion: new Map(), onToggleTurnActivity: noop, shouldAnimateUserMessage: () => false,
    onUserAnimationConsumed: noop, streamingTailKey: null, liveTail: createLiveTailStore(), sessionIsWorking: false,
    activeStreamingMessageId: null, activeStreamingPhase: null,
};
const synthetic = (id: string, metadata: Metadata, text: string): SyntheticMessage => ({
    id, role: 'synthetic', sessionID, time: { created: 9 }, text, metadata,
});
const firstRow = (info: SyntheticMessage): RenderRow => ({
    kind: 'ungrouped', key: info.id, entry: { kind: 'ungrouped', key: info.id, isFirstRow: true, message: { info, parts: [] } },
});
const unavailable = (): never => { throw new Error('Unexpected mobile navigation'); };

let harness: InstanceType<typeof ParityHarness> | undefined;
let view: InstanceType<typeof RowView> | undefined;
const { isBotsPageOpen, botsPageTarget } = useUIStore.getState();

afterEach(async () => {
    view?.dispose();
    view = undefined;
    await harness?.dispose();
    harness = undefined;
    useUIStore.setState({ isBotsPageOpen, botsPageTarget });
});
afterAll(async () => { await dom.restore(); });

async function draw(row: RenderRow): Promise<{ shown: InstanceType<typeof ParityHarness>; context: NativeContext }> {
    const shown = new ParityHarness();
    harness = shown;
    const context = await shown.render();
    await shown.commit(() => { view = new RowView(shown.native, row, env, context); });
    return { shown, context };
}

const toggleOf = (root: HTMLElement) => root.querySelector<HTMLElement>('[role="button"][aria-expanded]');

const recoveries: readonly { readonly name: string; readonly metadata: Metadata }[] = [
    { name: 'restart continuation', metadata: { source: 'openchamber-notice', kind: 'restart-resume', at: 5, cause: 'process-exited', tool: null } },
    { name: 'interrupted question answer', metadata: { source: 'openchamber-notice', kind: 'question-answer', at: 5, cause: 'inactivity', answers: [{ question: 'Color?', answer: 'Blue' }] } },
    { name: 'PR fix-loop report', metadata: { source: 'openchamber-notice', kind: 'fix-loop', loopId: 'loop-1' } },
];

for (const { name, metadata } of recoveries) {
    test(`a ${name} renders as a collapsed recovery row`, async () => {
        const { shown, context } = await draw(firstRow(synthetic('resume', metadata, 'Agent context')));
        const toggle = toggleOf(shown.native);
        expect(toggle?.getAttribute('aria-expanded')).toBe('false');
        expect(toggle?.getAttribute('aria-label')).toBe(context.i18n.t('chat.openchamberResume.show'));
    });
}

const bot = synthetic('msg_bot', { source: 'openchamber-notice', kind: 'bot', projectId: 'project', itemId: 'item', eventId: 'event' }, 'Review feedback details');

const openItemButton = (root: HTMLElement, label: string) => [...root.querySelectorAll('button')].find((button) => button.textContent === label);

test('a bot notice is a collapsed system line that expands to the complete provider text', async () => {
    const { shown, context } = await draw(firstRow(bot));
    const toggle = toggleOf(shown.native);
    expect(shown.native.textContent).toContain(context.i18n.t('chat.openchamberResume.bot'));
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(shown.native.querySelector('[data-message-role="user"]')).toBeNull();
    await shown.commit(() => toggle?.click());
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    expect(shown.native.textContent).toContain(bot.text);
});

test('a bot notice opens the recorded item with desktop navigation', async () => {
    const { shown, context } = await draw(firstRow(bot));
    await shown.commit(() => toggleOf(shown.native)?.click());
    const open = openItemButton(shown.native, context.i18n.t('chat.openchamberResume.openBotItem'));
    expect(open).toBeDefined();
    await shown.commit(() => open?.click());
    expect(useUIStore.getState().botsPageTarget).toEqual({ projectId: 'project', itemId: 'item' });
    expect(useUIStore.getState().isBotsPageOpen).toBe(true);
});

test('a bot notice opens the recorded item in the dedicated mobile surface', async () => {
    const row = firstRow(bot);
    const { shown, context } = await draw(row);
    let opened = 0;
    const mobile: MobileAppActions = {
        openBots: () => { opened += 1; }, openChanges: unavailable, openFiles: unavailable, openSourceBoard: unavailable,
        openSettingsPage: unavailable, openUpdate: unavailable, openScheduledTasks: unavailable, openPlan: unavailable, openReceivedPage: unavailable,
    };
    const toolRows = context.toolRows;
    if (!toolRows) throw new Error('Expected a tool row environment');
    await shown.commit(() => view?.update(row, env, { ...context, toolRows: { ...toolRows, mobileActions: mobile } }));
    await shown.commit(() => toggleOf(shown.native)?.click());
    await shown.commit(() => openItemButton(shown.native, context.i18n.t('chat.openchamberResume.openBotItem'))?.click());
    expect(opened).toBe(1);
    expect(useUIStore.getState().botsPageTarget).toEqual({ projectId: 'project', itemId: 'item' });
    expect(useUIStore.getState().isBotsPageOpen).toBe(false);
});
