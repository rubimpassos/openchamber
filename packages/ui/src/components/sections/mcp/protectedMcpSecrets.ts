import type { ProtectedForm } from './protectedMcpForm';

type SecretInput = ProtectedForm['oauth']['clientSecret'];
type SecretEntry = { readonly label: string; readonly input: SecretInput };
const SLOT_MAX = 32;
const OAUTH_CLIENT_SECRET = 'oauth_client_secret';

/** Slot names follow the broker grammar, and preserve existing assignments. */
export const slotFor = (label: string, taken: ReadonlySet<string>): string => {
  const base = label.toLowerCase().replace(/[^a-z0-9_-]/g, '_').replace(/^[^a-z0-9]+/, '').slice(0, SLOT_MAX) || 'secret';
  if (!taken.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const tail = `-${suffix}`;
    const candidate = `${base.slice(0, SLOT_MAX - tail.length)}${tail}`;
    if (!taken.has(candidate)) return candidate;
  }
};

export const secretInputsOf = (form: ProtectedForm): SecretEntry[] => {
  const inputs = form.transport === 'stdio'
    ? form.env.flatMap((row): SecretEntry[] => (row.kind === 'secret' || row.kind === 'secretFile' ? [{ label: row.key, input: row }] : []))
    : form.headers.flatMap((row): SecretEntry[] => (row.kind === 'secret' ? [{ label: row.name, input: row }] : []));
  const { clientSecret } = form.oauth;
  if (form.oauth.enabled && (clientSecret.slot !== null || clientSecret.stored || clientSecret.secret)) inputs.push({ label: OAUTH_CLIENT_SECRET, input: clientSecret });
  return inputs;
};

/** The same assignment order is used for submission and broker field errors. */
export const slotAssigner = (form: ProtectedForm): ((input: SecretInput, label: string) => string) => {
  const taken = new Set(secretInputsOf(form).flatMap(({ input }) => (input.slot === null ? [] : [input.slot])));
  const assigned = new Map<SecretInput, string>();
  return (input, label) => {
    const known = input.slot ?? assigned.get(input);
    if (known !== undefined) return known;
    const slot = slotFor(label, taken);
    taken.add(slot);
    assigned.set(input, slot);
    return slot;
  };
};

export const fieldForSecretSlot = (form: ProtectedForm, slot: string): string | null => {
  const slotOf = slotAssigner(form);
  for (const { label, input } of secretInputsOf(form)) {
    if (slotOf(input, label) !== slot) continue;
    if (input === form.oauth.clientSecret) return `${form.transport}.oauth.clientSecret`;
    return form.transport === 'stdio' ? `stdio.env.${label}` : `http.headers.${label}`;
  }
  return null;
};
