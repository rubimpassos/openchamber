import { catalogMcpComponent, getCatalogEntry, type CatalogEntry } from './registry';

export const interpolateCatalogTokens = (template: string, values: Record<string, string>): string =>
  template.replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g, (match, id: string) => {
    const value = values[id];
    return value !== undefined && value.trim() !== '' ? value.trim() : match;
  });

const catalogTokensOf = (template: string, text: string): Record<string, string> | null => {
  const ids: string[] = [];
  const pattern = template.split(/(\{[a-zA-Z][a-zA-Z0-9]*\})/).map((part) => {
    if (!/^\{.*\}$/.test(part)) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    ids.push(part.slice(1, -1));
    return '([^/?#]+)';
  }).join('');
  const match = new RegExp(`^${pattern}$`).exec(text);
  return match ? Object.fromEntries(ids.map((id, index) => [id, match[index + 1]])) : null;
};

export const catalogEntryOfServer = (name: string, url: string | undefined): { entry: CatalogEntry; inputs: Record<string, string> } | null => {
  const entry = getCatalogEntry(name);
  const template = entry ? catalogMcpComponent(entry)?.remote?.url : undefined;
  if (!entry || !template || !url) return null;
  const inputs = catalogTokensOf(template.split('?')[0], url.split(/[?#]/)[0]);
  return inputs ? { entry, inputs } : null;
};

export const catalogEntryHasAllInputs = (entry: CatalogEntry, values: Record<string, string>): boolean =>
  (entry.inputs ?? []).every((input) => {
    const value = values[input.id];
    return !input.required || (value !== undefined && value.trim() !== '');
  });
