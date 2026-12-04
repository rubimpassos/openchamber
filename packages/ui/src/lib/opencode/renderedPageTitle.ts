const TITLE_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: "\"", "#39": "'", apos: "'", nbsp: " " } as const
const RENDER_PAGE_MAX_TITLE_LENGTH = 120
const elementText = (html: string, pattern: RegExp): string => (pattern.exec(html)?.[1] ?? "")
  .replace(/<[^>]*>/g, " ")
  .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, entity: keyof typeof TITLE_ENTITIES) => TITLE_ENTITIES[entity])
  .replace(/\s+/g, " ")
  .trim()
export const pageTitleFromHtml = (html: string): string => (
  elementText(html, /<title\b[^>]*>([\s\S]*?)<\/title>/i)
  || elementText(html, /<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i)
).slice(0, RENDER_PAGE_MAX_TITLE_LENGTH).trim()
