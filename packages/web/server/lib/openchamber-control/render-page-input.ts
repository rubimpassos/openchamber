import { OpenChamberControlError } from './error.js';
import { isString } from '../shared/guards.js';

export const RENDER_PAGE_MAX_HTML_LENGTH = 200_000;
export const RENDER_PAGE_MAX_TITLE_LENGTH = 120;
export const TITLE_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' } as const;
const elementText = (html: string, pattern: RegExp) => (pattern.exec(html)?.[1] ?? '')
  .replace(/<[^>]*>/g, ' ')
  .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, entity: keyof typeof TITLE_ENTITIES) => TITLE_ENTITIES[entity])
  .replace(/\s+/g, ' ')
  .trim();
export const renderPageTitleFromHtml = (html: string) => (
  elementText(html, /<title\b[^>]*>([\s\S]*?)<\/title>/i)
  || elementText(html, /<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i)
).slice(0, RENDER_PAGE_MAX_TITLE_LENGTH).trim();

export function normalizeRenderPageInput(input: { readonly html?: unknown; readonly ui?: unknown; readonly title?: unknown }) {
  const html = isString(input.html) ? input.html : '';
  const ui = isString(input.ui) ? input.ui : '';
  if (html.trim() && ui.trim()) throw new OpenChamberControlError('Send html or ui, not both', 400);
  if (!html.trim() && !ui.trim()) {
    throw new OpenChamberControlError('html or ui is required: one complete, self-contained HTML document, or one complete openui-lang program. Send it and title together in one call', 400);
  }
  const [format, content] = ui.trim() ? ['ui', ui] as const : ['html', html] as const;
  if (content.length > RENDER_PAGE_MAX_HTML_LENGTH) {
    throw new OpenChamberControlError(`${format} is ${content.length} characters; the limit is ${RENDER_PAGE_MAX_HTML_LENGTH}. Make the page smaller`, 400);
  }
  const title = (isString(input.title) ? input.title.trim() : '') || (html ? renderPageTitleFromHtml(html) : '') || 'Page';
  if (title.length > RENDER_PAGE_MAX_TITLE_LENGTH) {
    throw new OpenChamberControlError(`title is ${title.length} characters; the limit is ${RENDER_PAGE_MAX_TITLE_LENGTH}`, 400);
  }
  return { html, body: { format, content }, title } as const;
}
