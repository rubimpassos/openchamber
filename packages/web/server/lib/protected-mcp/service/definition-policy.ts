import { isPlainObject, isString } from '../../shared/guards.js';
import type { JsonValue } from '../../shared/json-values.js';
import type { ArgumentPolicyRule, ToolPolicy } from './definition-types.js';
import { fail, MAX_ITEMS, onlyKeys, plainText } from './definition-values.js';

const TOOL_PATTERN = /^[A-Za-z0-9_.:/-]{1,128}\*?$(?![\s\S])/;
const ARGUMENT_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$(?![\s\S])/;
const VALUE_PATTERN = /^[^*]+\*?$(?![\s\S])/;
const MAX_PATTERNS = 512;
const hasControl = (text: string): boolean => [...text].some((character) => {
  const code = character.charCodeAt(0);
  return code < 0x20 || code === 0x7f;
});

function parsePatterns(value: JsonValue | undefined, field: string, pattern: RegExp): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_PATTERNS ||
    !value.every((item: JsonValue): item is string => isString(item) && item.length <= 512 && !hasControl(item) && pattern.test(item))) {
    fail('invalid_definition', field);
  }
  return [...new Set(value)];
}

function parseArgumentRule(value: JsonValue, field: string): ArgumentPolicyRule {
  if (!isPlainObject(value)) fail('invalid_definition', field);
  onlyKeys(value, ['tool', 'argument', 'allow', 'deny'], field);
  const tool = plainText(value.tool, `${field}.tool`, { max: 129 });
  const argument = plainText(value.argument, `${field}.argument`, { max: 128 });
  if (!TOOL_PATTERN.test(tool)) fail('invalid_definition', `${field}.tool`);
  if (!ARGUMENT_NAME.test(argument)) fail('invalid_definition', `${field}.argument`);
  const allow = parsePatterns(value.allow, `${field}.allow`, VALUE_PATTERN);
  const deny = parsePatterns(value.deny, `${field}.deny`, VALUE_PATTERN);
  if (allow !== undefined && deny !== undefined) return { tool, argument, allow, deny };
  if (allow !== undefined) return { tool, argument, allow };
  if (deny !== undefined) return { tool, argument, deny };
  return fail('invalid_definition', field);
}

export function parsePolicy(value: JsonValue | undefined): ToolPolicy {
  if (value === undefined) return {};
  if (!isPlainObject(value)) fail('invalid_definition', 'policy');
  onlyKeys(value, ['allowTools', 'denyTools', 'defaultArguments', 'argumentPolicy'], 'policy');
  const allowTools = parsePatterns(value.allowTools, 'policy.allowTools', TOOL_PATTERN);
  const denyTools = parsePatterns(value.denyTools, 'policy.denyTools', TOOL_PATTERN);
  const result: { -readonly [Key in keyof ToolPolicy]: ToolPolicy[Key] } = {};
  if (allowTools) result.allowTools = allowTools;
  if (denyTools) result.denyTools = denyTools;
  if (value.argumentPolicy !== undefined) {
    if (!Array.isArray(value.argumentPolicy) || value.argumentPolicy.length > MAX_ITEMS) fail('invalid_definition', 'policy.argumentPolicy');
    result.argumentPolicy = value.argumentPolicy.map((rule, index) => parseArgumentRule(rule, `policy.argumentPolicy.${index}`));
  }
  if (value.defaultArguments !== undefined) {
    const defaults = value.defaultArguments;
    if (!isPlainObject(defaults) || Object.keys(defaults).length > MAX_ITEMS) fail('invalid_definition', 'policy.defaultArguments');
    const parsedDefaults: Record<string, string> = {};
    for (const [name, item] of Object.entries(defaults)) {
      if (!ARGUMENT_NAME.test(name)) fail('invalid_definition', `policy.defaultArguments.${name}`);
      parsedDefaults[name] = plainText(item, `policy.defaultArguments.${name}`, { max: 512 });
    }
    result.defaultArguments = parsedDefaults;
  }
  return result;
}
