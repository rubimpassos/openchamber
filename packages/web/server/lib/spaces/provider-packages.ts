const HEADER_BY_PACKAGE: ReadonlyMap<unknown, string> = new Map([
  ['aisdk:@ai-sdk/openai-compatible', 'authorization'],
  ['aisdk:@ai-sdk/openai', 'authorization'],
  ['aisdk:@ai-sdk/anthropic', 'x-api-key'],
  ['@opencode/ai/providers/openai-compatible', 'authorization'],
  ['@opencode/ai/providers/openai-compatible/responses', 'authorization'],
  ['@opencode/ai/providers/openai-compatible-responses', 'authorization'],
  ['@opencode/ai/providers/openai', 'authorization'],
  ['@opencode/ai/providers/openai/chat', 'authorization'],
  ['@opencode/ai/providers/openai/responses', 'authorization'],
  ['@opencode/ai/providers/anthropic', 'x-api-key'],
  ['@opencode/ai/providers/anthropic-compatible', 'x-api-key'],
]);

export const headerOfPackage = <Package>(packageName: Package) => HEADER_BY_PACKAGE.get(packageName) ?? null;
