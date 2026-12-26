import { isPlainObject, isString } from '../../shared/guards.js';
import type { JsonObject, JsonValue } from '../../shared/json-values.js';
import type { ToolPolicy } from './definition-types.js';

const matches = (patterns: readonly string[], value: JsonValue | undefined): boolean =>
  isString(value) && patterns.some((pattern) => pattern.endsWith('*') ? value.startsWith(pattern.slice(0, -1)) : value === pattern);

export function toolAllowed(policy: ToolPolicy, name: JsonValue | undefined): boolean {
  if (!isString(name)) return false;
  if (policy.allowTools && !matches(policy.allowTools, name)) return false;
  return !(policy.denyTools && matches(policy.denyTools, name));
}

type ToolCallResult =
  | { readonly permitted: true; readonly params: JsonObject }
  | { readonly permitted: false; readonly message: string };

export function applyToolPolicy(policy: ToolPolicy, params: JsonObject, declared: ReadonlySet<string> | undefined): ToolCallResult {
  if (!toolAllowed(policy, params.name)) {
    return { permitted: false, message: 'The administrator does not allow this tool on this connection.' };
  }
  const given = isPlainObject(params.arguments) ? params.arguments : {};
  const filled = { ...given };
  // Preserve malformed arguments for the upstream's validation.
  const canDefault = params.arguments === undefined || isPlainObject(params.arguments);
  if (canDefault && policy.defaultArguments && declared) {
    for (const [name, value] of Object.entries(policy.defaultArguments)) {
      if (declared.has(name) && !Object.hasOwn(given, name)) filled[name] = value;
    }
  }
  for (const rule of policy.argumentPolicy ?? []) {
    if (!matches([rule.tool], params.name)) continue;
    const value = filled[rule.argument];
    if ((rule.deny && matches(rule.deny, value)) || (rule.allow && !matches(rule.allow, value))) {
      return { permitted: false, message: `The administrator does not allow argument "${rule.argument}" for tool "${rule.tool}" on this connection.` };
    }
  }
  return { permitted: true, params: canDefault && policy.defaultArguments && declared ? { ...params, arguments: filled } : params };
}
