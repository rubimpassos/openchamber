import type { ProtectedDefinition } from './protectedMcp';

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : Number(a > b))).map(([key, item]) => [key, canonical(item)]));
};

/** Mirrors the service's destination fingerprint, excluding policy and instructions. */
const destinationOf = (definition: ProtectedDefinition) => canonical(definition.transport === 'stdio'
  ? { transport: 'stdio', command: definition.stdio.command, args: definition.stdio.args, env: definition.stdio.env,
    oauth: definition.stdio.oauth, awsSso: definition.stdio.awsSso }
  : { transport: 'http', url: definition.http.url, headers: definition.http.headers, oauth: definition.http.oauth ?? null });

/** Reordering a record does not rebind secrets. An explicit empty field can. */
export const destinationChanged = (saved: ProtectedDefinition, next: ProtectedDefinition): boolean =>
  JSON.stringify(destinationOf(saved)) !== JSON.stringify(destinationOf(next));
