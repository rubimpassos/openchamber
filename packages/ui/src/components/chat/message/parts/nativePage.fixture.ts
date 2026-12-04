import type { JsonValue, Session, ToolPart } from '@/lib/opencode/model';

import { PLOT_DATA_URL, SCOPE, SESSION_ID, appears, conversationSession } from './retainedPage.fixture';

export const NATIVE_HTML = '<!doctype html><html><body><img id="plot" src="/repo/plot.png"><button class="oc-button">Ship it</button></body></html>';
const PLOT_PNG = PLOT_DATA_URL.slice(PLOT_DATA_URL.indexOf(',') + 1);

/** The work chat's own record: the marker a native root carries, with no item behind it. */
export const workSession = (): Session => ({
  ...conversationSession(false),
  metadata: { openchamber: { automation: { source: 'bot', role: 'work', botId: 'bot-1', projectId: SCOPE.projectId, mainSessionId: 'ses_main' } } },
});

type Source = { readonly sessionId: string; readonly messageId: string; readonly callId: string };

/**
 * One render call of a work chat and the page the host retained for it, as the
 * managed tool records them: the wait names no capture, and the result names it.
 */
export function nativeCase(digit: string, { html = NATIVE_HTML, artifactFor = 'result' }: { readonly html?: string; readonly artifactFor?: string | null } = {}) {
  const artifactId = `artifact_${digit.repeat(64).slice(0, 64)}`;
  const callId = `call-${digit}`;
  const source: Source = { sessionId: SESSION_ID, messageId: 'msg-1', callId };
  const artifact = (id = artifactId, from: Source = source) => ({
    id, title: 'Calculator result', kind: 'evidence', requirement: 'result', createdAt: 1,
    source: from, interaction: 'awaitAnswer', incompleteAssets: [],
  });
  const page = { html, title: 'Calculator result', awaitAnswer: true };
  const input = artifactFor === null ? page : { ...page, artifactFor };
  const part = (state: ToolPart['state']): ToolPart => ({
    id: `part-${digit}`, sessionID: SESSION_ID, messageID: 'msg-1', type: 'tool', tool: 'openchamber_render', callID: callId, state,
  });
  const answer = { answered: true, summary: 'Ship it', data: { choice: 'ship' } };
  const ended = { openchamber: { schemaVersion: 1, action: 'render.page', ok: true, answer } };
  return {
    artifactId, callId, artifact,
    path: `/api/bots/work/${SESSION_ID}/artifacts/${artifactId}`,
    read: (named: JsonValue = artifact()) => ({
      artifact: named,
      payload: { version: 1, body: { format: 'html', content: html }, assets: [{ source: '/repo/plot.png', status: 'ready', mime: 'image/png', data: PLOT_PNG }] },
    }),
    waiting: () => part({ status: 'running', input, time: { start: 1 } }),
    /** The settled call. `named` is what its result says was retained; `null` is a page nothing retained. */
    answered: (named: JsonValue | null = { ...artifact(), publication: 'captured' }) => part({
      status: 'completed', input, metadata: ended, time: { start: 1, end: 2 },
      output: JSON.stringify({
        schemaVersion: 1, ok: true, action: 'render.page',
        data: named === null ? { title: 'Calculator result', answer } : { title: 'Calculator result', answer, artifact: named },
      }),
    }),
    /** The settled call as a history page delivers it: the result is left out until someone asks for it. */
    shelled: () => part({
      status: 'completed', input, output: '', time: { start: 1, end: 2 },
      metadata: { ...ended, openchamberContentShell: { chars: 900 } },
    }),
  };
}

export const frame = (host: HTMLElement) => appears('the page frame', () => host.querySelector('iframe'));
export const plotOf = (srcdoc: string) => new DOMParser().parseFromString(srcdoc, 'text/html').querySelector('#plot')?.getAttribute('src');
export const failureNotice = (host: HTMLElement) => appears('the failure notice', () => host.querySelector('[data-retained-page="failed"]'));
export const pendingNotice = (host: HTMLElement) => appears('the pending notice', () => host.querySelector('[data-retained-page="pending"]'));
export const drawn = (host: HTMLElement) => [...host.querySelectorAll('iframe, [data-ui-render-part]')];
